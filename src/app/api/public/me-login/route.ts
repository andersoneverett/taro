import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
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
import { resolveExpectedTurnstileHostname } from "@/lib/security/subdomain";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { emailSchema } from "@/lib/validation/org";

const GENERIC_SUCCESS_MESSAGE =
  "If a volunteer record exists for that email, a sign-in link has been sent.";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

const meLoginSchema = z
  .object({
    email: emailSchema,
    turnstile_token: z
      .string()
      .trim()
      .min(1, "Please complete the human verification check."),
  })
  .strict();

/**
 * Slug-free passwordless volunteer sign-in link request (/me).
 * Tightening #3:
 * - Verifies Turnstile with action="me_login" and primary hostname
 * - Matches operational orgs ONLY (status='active' AND paused_at/suspended_at/deleted_at IS NULL)
 * - Returns ONE identical 200 response whether 0, 1, or N campaigns match (zero enumeration).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Please send a valid request.", code: "validation_error" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = meLoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Please enter a valid email address and complete verification.",
        code: "validation_error",
      },
      { status: 422, headers: NO_STORE_HEADERS },
    );
  }

  const env = getServerEnv();
  const clientIp = getClientIp(request);
  const turnstile = await verifyTurnstileToken({
    token: parsed.data.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
    expectedAction: "me_login",
    expectedHostname: resolveExpectedTurnstileHostname(request, {
      surface: "primary",
      appBaseUrl: env.APP_BASE_URL,
    }),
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
    key: buildIpRateLimitKey("me_login_ip", clientIp),
    limit: SUPPORTER_ACCESS_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      {
        error:
          "Too many sign-in link requests. Please wait a few minutes and try again.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const emailAllowed = await enforceRateLimit({
    key: buildOrgEmailRateLimitKey(
      "me_login_email",
      "global",
      parsed.data.email,
    ),
    limit: SUPPORTER_ACCESS_ORG_EMAIL_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!emailAllowed) {
    return NextResponse.json(
      {
        error:
          "Too many sign-in link requests for this email. Please try again later.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const admin = createSupabaseAdminClient();
    const { data: matchRows, error: lookupError } = await admin
      .from("people")
      .select("id, orgs!inner(id, status, paused_at, suspended_at, deleted_at)")
      .eq("email", parsed.data.email)
      .eq("orgs.status", "active")
      .is("orgs.paused_at", null)
      .is("orgs.suspended_at", null)
      .is("orgs.deleted_at", null)
      .limit(1);

    if (lookupError) {
      logger.warn("me-login lookup failed", {
        route: "POST /api/public/me-login",
        pg_code: lookupError.code ?? "unknown",
      });
    } else if (matchRows && matchRows.length > 0) {
      const env = getServerEnv();
      const baseUrl = env.APP_BASE_URL.replace(/\/+$/, "");
      const anon = createSupabaseEphemeralAnonClient();
      const { error: otpError } = await anon.auth.signInWithOtp({
        email: parsed.data.email,
        options: {
          emailRedirectTo: `${baseUrl}/auth/confirm?next=%2Fme`,
        },
      });
      if (otpError) {
        logger.warn("me-login signInWithOtp returned error", {
          route: "POST /api/public/me-login",
          code: otpError.status ?? "unknown",
        });
      }
    }
  } catch (err) {
    logger.warn("me-login encountered unexpected error", {
      route: "POST /api/public/me-login",
      reason: err instanceof Error ? err.message : "unknown",
    });
  }

  return NextResponse.json(
    { message: GENERIC_SUCCESS_MESSAGE },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
