import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  FIFTEEN_MINUTES_SECONDS,
  JOIN_IP_LIMIT,
  JOIN_ORG_EMAIL_LIMIT,
  buildIpRateLimitKey,
  buildOrgEmailRateLimitKey,
  enforceRateLimit,
  getClientIp,
  getTurnstileRemoteIp,
} from "@/lib/rate-limit";
import { resolveExpectedTurnstileHostname } from "@/lib/security/subdomain";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";
import { sanitizePublicAttribution } from "@/lib/validation/rsvp";
import { publicJoinSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const normalizedSlug = orgSlug.trim().toLowerCase();
  if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
    return NextResponse.json(
      { error: "Workspace not found.", code: "not_found" },
      { status: 404, headers: NO_STORE },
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

  const parsed = publicJoinSchema.safeParse(body);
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
  // Honeypot: silently succeed with zero DB mutations or email sends.
  if (
    (d.website && d.website.trim().length > 0) ||
    (d.company && d.company.trim().length > 0)
  ) {
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  }

  const env = getServerEnv();
  const expectedHostname = resolveExpectedTurnstileHostname(request, {
    surface: "public_org",
    orgSlug,
    appBaseUrl: env.APP_BASE_URL,
  });

  const clientIp = getClientIp(request);
  const turnstile = await verifyTurnstileToken({
    token: d.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
    expectedAction: "join",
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
    key: buildIpRateLimitKey("join_ip", clientIp),
    limit: JOIN_IP_LIMIT,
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

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, status")
    .eq("slug", normalizedSlug)
    .eq("status", "active")
    .maybeSingle();

  if (!org) {
    return NextResponse.json(
      { error: "Workspace not found.", code: "not_found" },
      { status: 404, headers: NO_STORE },
    );
  }

  const emailAllowed = await enforceRateLimit({
    key: buildOrgEmailRateLimitKey("join_email", org.id, d.email),
    limit: JOIN_ORG_EMAIL_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!emailAllowed) {
    return NextResponse.json(
      {
        error: "Too many signup attempts for this email. Please try again later.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE },
    );
  }

  const attribution = sanitizePublicAttribution({
    source_code: d.source_code,
    utm_source: d.utm_source,
    utm_medium: d.utm_medium,
    utm_campaign: d.utm_campaign,
    referral_code: d.referral_code,
  });

  const personId = randomUUID();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const unsubToken = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets: env.tokenSecrets,
  });

  const { data, error } = await admin.rpc("upsert_supporter_from_join_form", {
    p_org_id: org.id,
    p_person_id: personId,
    p_unsub_hash: unsubToken.tokenHash,
    p_unsub_key_ver: keyVersion,
    p_input: {
      first_name: d.first_name,
      last_name: d.last_name,
      email: d.email,
      phone: d.phone,
      ward_precinct: d.ward_precinct ?? null,
      preferred_language: d.preferred_language ?? null,
      availability: d.availability ?? [],
      interests: d.interests ?? [],
      preferred_contact_method: d.preferred_contact_method ?? null,
      email_updates_opt_in: d.email_updates_opt_in,
      source_code: attribution.source_code,
      utm_source: attribution.utm_source,
      utm_medium: attribution.utm_medium,
      utm_campaign: attribution.utm_campaign,
      referral_code: attribution.referral_code,
    } as unknown as Json,
  });

  if (error) {
    logger.error("upsert_supporter_from_join_form RPC failed", {
      route: "POST /api/public/[orgSlug]/join",
      pg_code: error.code ?? "unknown",
      message: error.message,
    });
    return NextResponse.json(
      {
        error: "We couldn't complete your signup right now. Please try again.",
        code: "join_failed",
      },
      { status: 500, headers: NO_STORE },
    );
  }

  const result = data as { created?: boolean; outbox_id?: string | null } | null;
  // Drain join_welcome STRICTLY for net-new supporters (existing emails produce zero mutations/emails).
  if (result?.created === true && result.outbox_id) {
    await scheduleOutboxDrain(result.outbox_id);
  }

  // Identical response for net-new and existing emails (zero email-existence oracle).
  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
}
