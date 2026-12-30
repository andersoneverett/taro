import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireSupporterOrMember } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function generateReferralCode(length = 8): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireSupporterOrMember(request, { orgSlug });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (guard.org.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "This workspace is currently suspended and read-only.",
          code: "org_suspended",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  if (!guard.personAccount) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "No supporter profile is linked to your account in this workspace.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  let code: string | null = null;
  let lastError: { code?: string; message?: string } | null = null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateReferralCode(8);
    const { data, error } = await admin.rpc("ensure_supporter_referral_code", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_candidate_code: candidate,
    });
    if (!error && typeof data === "string") {
      code = data;
      break;
    }
    lastError = error;
    if (error?.code !== "23505" && !error?.message?.includes("referral_code_collision")) {
      break;
    }
  }

  if (!code) {
    logger.error("ensure_supporter_referral_code RPC failed", {
      route: "POST /api/orgs/[orgSlug]/me/referral-code",
      pg_code: lastError?.code ?? "unknown",
      message: lastError?.message ?? "unknown",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not create your share link right now. Please try again.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const baseUrl = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
  const slugEnc = encodeURIComponent(guard.org.slug);
  const codeEnc = encodeURIComponent(code);

  return guard.applyCookies(
    NextResponse.json(
      {
        referral_code: code,
        hub_url: `${baseUrl}/${slugEnc}?ref=${codeEnc}`,
        join_url: `${baseUrl}/${slugEnc}/join?ref=${codeEnc}`,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
