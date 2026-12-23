import { randomUUID } from "node:crypto";
import { after, NextResponse, type NextRequest } from "next/server";
import { drainSingleOutboxRow } from "@/lib/email/outbox";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  FIFTEEN_MINUTES_SECONDS,
  RSVP_IP_LIMIT,
  RSVP_ORG_EMAIL_LIMIT,
  buildIpRateLimitKey,
  buildOrgEmailRateLimitKey,
  enforceRateLimit,
  getClientIp,
  getTurnstileRemoteIp,
} from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";
import { publicRsvpSchema } from "@/lib/validation/rsvp";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const normalizedSlug = orgSlug.trim().toLowerCase();
  if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = publicRsvpSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid RSVP input",
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }

  const clientIp = getClientIp(request);
  const turnstile = await verifyTurnstileToken({
    token: parsed.data.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
  });
  if (!turnstile.success) {
    return NextResponse.json(
      { error: "Human verification failed. Please try again.", code: "turnstile_failed" },
      { status: 400 },
    );
  }

  const ipAllowed = await enforceRateLimit({
    key: buildIpRateLimitKey("rsvp_ip", clientIp),
    limit: RSVP_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      { error: "Too many RSVP attempts. Please wait a few minutes and try again.", code: "rate_limited" },
      { status: 429 },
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
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const { data: event } = await admin
    .from("events")
    .select("id, status, address_text, event_private_details(join_url)")
    .eq("id", eventId)
    .eq("org_id", org.id)
    .eq("status", "published")
    .maybeSingle();

  if (!event) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const emailAllowed = await enforceRateLimit({
    key: buildOrgEmailRateLimitKey("rsvp_email", org.id, parsed.data.email),
    limit: RSVP_ORG_EMAIL_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!emailAllowed) {
    return NextResponse.json(
      { error: "Too many RSVP attempts for this email. Please try again later.", code: "rate_limited" },
      { status: 429 },
    );
  }

  // Pre-generate UUIDs & compute versioned HMAC hashes in Node before calling RPC.
  const env = getServerEnv();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const personId = randomUUID();
  const manageTokenId = randomUUID();

  const unsubToken = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets: env.tokenSecrets,
  });
  const manageToken = deriveVersionedToken({
    purpose: "manage",
    keyVersion,
    rowId: manageTokenId,
    secrets: env.tokenSecrets,
  });

  const { data: rpcRows, error: rpcError } = await admin.rpc(
    "create_or_update_rsvp",
    {
      p_org_id: org.id,
      p_event_id: event.id,
      p_person_id: personId,
      p_unsub_hash: unsubToken.tokenHash,
      p_unsub_key_ver: keyVersion,
      p_manage_token_id: manageTokenId,
      p_manage_hash: manageToken.tokenHash,
      p_manage_key_ver: keyVersion,
      p_person_input: {
        first_name: parsed.data.first_name,
        last_name: parsed.data.last_name,
        email: parsed.data.email,
        phone: parsed.data.phone,
        source_code: parsed.data.source_code,
        utm_source: parsed.data.utm_source,
        utm_medium: parsed.data.utm_medium,
        utm_campaign: parsed.data.utm_campaign,
        referral_code: parsed.data.referral_code,
      },
      p_shift_ids: parsed.data.shift_ids,
    },
  );

  if (rpcError) {
    logger.error("Public RSVP RPC failed", {
      code: rpcError.code ?? "unknown",
      message: rpcError.message,
    });
    if (rpcError.code === "P0002") {
      return NextResponse.json(
        {
          error: "That event or shift is no longer available.",
          code: "not_found",
        },
        { status: 404 },
      );
    }
    if (rpcError.code === "23505") {
      return NextResponse.json(
        {
          error: "You are already signed up for this shift.",
          code: "conflict",
        },
        { status: 409 },
      );
    }
    if (rpcError.code === "22P02" || rpcError.code === "23514") {
      return NextResponse.json(
        {
          error: "Please check your RSVP details and try again.",
          code: "invalid_input",
        },
        { status: 400 },
      );
    }
    return NextResponse.json(
      {
        error: "We couldn't complete your RSVP right now. Please try again.",
        code: "rsvp_failed",
      },
      { status: 500 },
    );
  }

  const row = rpcRows?.[0];
  const outcome = row?.outcome;
  if (outcome === "shift_full") {
    // Identical response & timing for both new and existing emails (strict anti-enumeration).
    // Do NOT drain confirm_resend synchronously here; the 15-min cron drains it.
    return NextResponse.json(
      { error: "Shift full", code: "shift_full" },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (row?.outbox_id) {
    const outboxId = row.outbox_id;
    after(async () => {
      try {
        await drainSingleOutboxRow(outboxId);
      } catch {
        // Best-effort post-response drain; cron retries any undelivered row.
      }
    });
  }

  const priv = Array.isArray(event.event_private_details)
    ? event.event_private_details[0]
    : event.event_private_details;

  return NextResponse.json(
    {
      ok: true,
      shift_ids: parsed.data.shift_ids,
      location: {
        address_text: event.address_text,
        join_url: priv?.join_url ?? null,
      },
    },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
