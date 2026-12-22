import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  generateCsprngReferralCode,
  mapSupporterRpcError,
} from "@/lib/crm/supporter-data";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { referralLinkPostSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid personId");
const MAX_REFERRAL_CODE_RETRIES = 5;

function buildReferralUrl(orgSlug: string, code: string): string {
  const baseUrl = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
  return `${baseUrl}/${encodeURIComponent(orgSlug)}?ref=${encodeURIComponent(code)}`;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  if (!uuidSchema.safeParse(personId).success) {
    const guard = await requireOrgRole(request, {
      orgSlug,
      allowedRoles: ["admin", "organizer"],
      requireActiveOrg: true,
    });
    if (!guard.ok) {
      guard.response.headers.set("Cache-Control", "no-store");
      return guard.response;
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid personId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let body: unknown = {};
  const rawText = await request.text();
  if (rawText.trim() !== "") {
    try {
      body = JSON.parse(rawText);
    } catch {
      const guard = await requireOrgRole(request, {
        orgSlug,
        allowedRoles: ["admin", "organizer"],
        requireActiveOrg: true,
      });
      if (!guard.ok) {
        guard.response.headers.set("Cache-Control", "no-store");
        return guard.response;
      }
      return guard.applyCookies(
        NextResponse.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
  }

  const parsed = referralLinkPostSchema.safeParse(body);
  if (!parsed.success) {
    const guard = await requireOrgRole(request, {
      orgSlug,
      allowedRoles: ["admin", "organizer"],
      requireActiveOrg: true,
    });
    if (!guard.ok) {
      guard.response.headers.set("Cache-Control", "no-store");
      return guard.response;
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid referral input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: parsed.data.rotate ? ["admin"] : ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  let lastError: { code?: string; message?: string } | null = null;

  for (let attempt = 0; attempt < MAX_REFERRAL_CODE_RETRIES; attempt += 1) {
    const candidateCode = generateCsprngReferralCode(10);
    const rpcRes = parsed.data.rotate
      ? await admin.rpc("rotate_person_referral_code", {
          p_org_id: guard.org.id,
          p_actor_user_id: guard.auth.userId,
          p_actor_aal: guard.auth.aal ?? "aal1",
          p_person_id: personId,
          p_new_code: candidateCode,
        })
      : await admin.rpc("ensure_person_referral_code", {
          p_org_id: guard.org.id,
          p_actor_user_id: guard.auth.userId,
          p_actor_aal: guard.auth.aal ?? "aal1",
          p_person_id: personId,
          p_code: candidateCode,
        });

    if (!rpcRes.error && rpcRes.data) {
      return guard.applyCookies(
        NextResponse.json(
          {
            referral_code: rpcRes.data,
            referral_url: buildReferralUrl(guard.org.slug, rpcRes.data),
          },
          { status: 200, headers: NO_STORE },
        ),
      );
    }

    lastError = rpcRes.error ?? {};
    if (lastError.code !== "23505") {
      break;
    }
  }

  const mapped = mapSupporterRpcError(lastError ?? {}, {
    conflictCode: "referral_code_conflict",
    conflictMessage: "Unable to allocate a unique referral code; please retry",
  });
  return guard.applyCookies(
    NextResponse.json(
      { error: mapped.error, code: mapped.code },
      { status: mapped.status, headers: NO_STORE },
    ),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (!uuidSchema.safeParse(personId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid personId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { error } = await admin.rpc("rotate_person_referral_code", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_new_code: null as unknown as string,
  });

  if (error) {
    const mapped = mapSupporterRpcError(error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { referral_code: null },
      { status: 200, headers: NO_STORE },
    ),
  );
}
