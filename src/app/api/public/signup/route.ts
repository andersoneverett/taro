import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  buildIpRateLimitKey,
  enforceRateLimit,
  FIFTEEN_MINUTES_SECONDS,
  getClientIp,
} from "@/lib/rate-limit";
import { resolveExpectedTurnstileHostname } from "@/lib/security/subdomain";
import {
  computeSignupPayloadHash,
  hashSignupEmail,
  selfServeSignupSchema,
} from "@/lib/signup/pending-signup";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyTurnstileToken } from "@/lib/turnstile";

const NO_STORE = { "Cache-Control": "no-store" };
const SIGNUP_IP_LIMIT = 10;
const SIGNUP_EMAIL_LIMIT = 5;
const DEFAULT_GLOBAL_DAILY_SIGNUP_CAP = 25;

export async function POST(request: NextRequest): Promise<NextResponse> {
  // Operator kill switch for open beta signups.
  if (process.env.SELF_SERVE_SIGNUP_ENABLED === "false") {
    return NextResponse.json(
      {
        error: "New workspace signups are temporarily paused. Please try again later.",
        code: "signups_paused",
      },
      { status: 503, headers: NO_STORE },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Please send a valid JSON request body.", code: "validation_error" },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = selfServeSignupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: humanizeZodError(
          parsed.error,
          "Please check your signup details and try again.",
        ),
        code: "validation_error",
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const d = parsed.data;
  // Honeypot: return identical 200 with zero DB writes or emails.
  if (
    (d.website && d.website.trim().length > 0) ||
    (d.company && d.company.trim().length > 0)
  ) {
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  }

  const env = getServerEnv();
  const clientIp = getClientIp(request);
  const expectedHostname = resolveExpectedTurnstileHostname(request, {
    surface: "primary",
    appBaseUrl: env.APP_BASE_URL,
  });

  const turnstile = await verifyTurnstileToken({
    token: d.turnstile_token,
    remoteIp: clientIp === "127.0.0.1" ? undefined : clientIp,
    expectedAction: "signup",
    expectedHostname,
  });
  if (!turnstile.success) {
    return NextResponse.json(
      {
        error: "Human verification failed. Please try again.",
        code: "turnstile_failed",
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const ipAllowed = await enforceRateLimit({
    key: buildIpRateLimitKey("signup_ip", clientIp),
    limit: SIGNUP_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      {
        error: "Too many signup attempts. Please wait a few minutes and try again.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE },
    );
  }

  const emailHash = hashSignupEmail(d.email, env.RATE_LIMIT_SALT);
  const emailAllowed = await enforceRateLimit({
    key: `signup_email:${emailHash.slice(0, 32)}`,
    limit: SIGNUP_EMAIL_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!emailAllowed) {
    return NextResponse.json(
      {
        error: "Too many signup attempts for this email. Please check your inbox or try again later.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE },
    );
  }

  const utcDay = new Date().toISOString().slice(0, 10);
  const dailyCap = Number.parseInt(
    process.env.SELF_SERVE_DAILY_SIGNUP_CAP ?? String(DEFAULT_GLOBAL_DAILY_SIGNUP_CAP),
    10,
  );
  const globalAllowed = await enforceRateLimit({
    key: `signup_global_day:${utcDay}`,
    limit: Number.isFinite(dailyCap) && dailyCap > 0 ? dailyCap : DEFAULT_GLOBAL_DAILY_SIGNUP_CAP,
    windowSeconds: 86_400,
  });
  if (!globalAllowed) {
    return NextResponse.json(
      {
        error: "We've reached today's free beta signup limit. Please check back tomorrow.",
        code: "daily_cap_reached",
      },
      { status: 429, headers: NO_STORE },
    );
  }

  const canonicalSlug = d.slug.replaceAll("-", "");
  const admin = createSupabaseAdminClient();
  const { data: existingOrg } = await admin
    .from("orgs")
    .select("id")
    .eq("slug_canonical", canonicalSlug)
    .maybeSingle();

  if (existingOrg) {
    return NextResponse.json(
      {
        error: "That workspace handle is already taken. Please pick another.",
        code: "slug_taken",
      },
      { status: 409, headers: NO_STORE },
    );
  }

  const payloadHash = computeSignupPayloadHash({
    org_name: d.org_name,
    slug: d.slug,
    org_type: d.org_type,
    team_size: d.team_size,
    seed_sample_data: d.seed_sample_data,
  });
  const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();

  // Check for existing pending signup with same (email_hash, client_request_id).
  const { data: existingPending } = await admin
    .from("pending_org_signups")
    .select("id, payload_hash")
    .eq("email_hash", emailHash)
    .eq("client_request_id", d.client_request_id)
    .maybeSingle();

  if (existingPending && existingPending.payload_hash !== payloadHash) {
    return NextResponse.json(
      {
        error: "This signup request ID was already used with different details.",
        code: "payload_hash_mismatch",
      },
      { status: 409, headers: NO_STORE },
    );
  }

  let pendingId = existingPending?.id ?? null;
  if (!pendingId) {
    const { data: inserted, error: insErr } = await admin
      .from("pending_org_signups")
      .insert({
        client_request_id: d.client_request_id,
        payload_hash: payloadHash,
        email_hash: emailHash,
        org_name: d.org_name,
        slug: d.slug,
        org_type: d.org_type,
        team_size: d.team_size,
        seed_sample_data: d.seed_sample_data,
        expires_at: expiresAt,
      })
      .select("id")
      .single();

    if (insErr || !inserted) {
      logger.error("Failed to insert pending_org_signups", {
        route: "POST /api/public/signup",
        pg_code: insErr?.code ?? "unknown",
      });
      return NextResponse.json(
        {
          error: "Could not start your signup right now. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      );
    }
    pendingId = inserted.id;
  }

  // Trigger Supabase email confirmation magic link; NEVER create admin membership pre-verification.
  const baseUrl = env.APP_BASE_URL.replace(/\/+$/, "");
  const { error: otpError } = await admin.auth.signInWithOtp({
    email: d.email,
    options: {
      shouldCreateUser: true,
      emailRedirectTo: `${baseUrl}/auth/confirm?next=/app`,
    },
  });

  if (otpError) {
    logger.warn("Self-serve signup signInWithOtp returned error", {
      route: "POST /api/public/signup",
      code: otpError.status ?? "unknown",
    });
  }

  // Identical pre-auth response regardless of whether the email already existed.
  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
}
