import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  FIFTEEN_MINUTES_SECONDS,
  SUPPORTER_ACCESS_IP_LIMIT,
  SUPPORTER_ACCESS_ORG_EMAIL_LIMIT,
  buildIpRateLimitKey,
  buildOrgEmailRateLimitKey,
  enforceRateLimit,
  getClientIp,
  getTurnstileRemoteIp,
} from "@/lib/rate-limit";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";
import { supporterAccessRequestSchema } from "@/lib/validation/supporters";

const GENERIC_SUCCESS_MESSAGE =
  "If a supporter record exists for that email, a sign-in link has been sent.";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Public passwordless supporter sign-in link request.
 * Strictly zero enumeration, zero admin.createUser, and zero request-time linking.
 * Actual person_accounts linking occurs ONLY inside POST /auth/confirm after verifyOtp.
 */
export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const normalizedSlug = orgSlug.trim().toLowerCase();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = supporterAccessRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid request input",
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 422, headers: NO_STORE_HEADERS },
    );
  }

  const clientIp = getClientIp(request);
  const turnstile = await verifyTurnstileToken({
    token: parsed.data.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
  });
  if (!turnstile.success) {
    return NextResponse.json(
      {
        error: "Human verification failed. Please try again.",
        code: "turnstile_failed",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const ipAllowed = await enforceRateLimit({
    key: buildIpRateLimitKey("supporter_access_ip", clientIp),
    limit: SUPPORTER_ACCESS_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      {
        error: "Too many sign-in link requests. Please wait a few minutes and try again.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  // Enforce per-(orgSlug, email) limit BEFORE org/person lookup to prevent enumeration.
  const emailAllowed = await enforceRateLimit({
    key: buildOrgEmailRateLimitKey(
      "supporter_access_email",
      normalizedSlug,
      parsed.data.email,
    ),
    limit: SUPPORTER_ACCESS_ORG_EMAIL_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!emailAllowed) {
    return NextResponse.json(
      {
        error: "Too many sign-in link requests for this email. Please try again later.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  if (normalizedSlug && !RESERVED_ORG_SLUGS.has(normalizedSlug)) {
    try {
      const admin = createSupabaseAdminClient();
      const { data: org } = await admin
        .from("orgs")
        .select("id, slug")
        .eq("slug", normalizedSlug)
        .eq("status", "active")
        .maybeSingle();

      if (org) {
        const { data: person } = await admin
          .from("people")
          .select("id")
          .eq("org_id", org.id)
          .eq("email", parsed.data.email)
          .maybeSingle();

        if (person) {
          const anon = createSupabaseEphemeralAnonClient();
          const env = getServerEnv();
          const emailRedirectTo = `${env.APP_BASE_URL.replace(/\/$/, "")}/auth/confirm?next=${encodeURIComponent(`/app/${org.slug}/me`)}`;
          const { error } = await anon.auth.signInWithOtp({
            email: parsed.data.email,
            options: {
              shouldCreateUser: true,
              emailRedirectTo,
            },
          });
          if (error) {
            logger.warn("Supporter signInWithOtp returned an error", {
              code: error.code,
              status: error.status,
            });
          }
        }
      }
    } catch (err) {
      logger.warn("Supporter access OTP dispatch failed", {
        err: err instanceof Error ? err.message : "unknown_error",
      });
    }
  }

  return NextResponse.json(
    { ok: true, message: GENERIC_SUCCESS_MESSAGE },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
