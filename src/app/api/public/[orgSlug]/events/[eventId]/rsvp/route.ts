import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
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
import { resolveExpectedTurnstileHostname } from "@/lib/security/subdomain";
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
  const expectedHostname = resolveExpectedTurnstileHostname(request, {
    surface: "public_org",
    orgSlug,
    appBaseUrl: getServerEnv().APP_BASE_URL,
  });
  const turnstile = await verifyTurnstileToken({
    token: parsed.data.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
    expectedHostname,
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

  if (parsed.data.join_waitlist) {
    const targetShiftId = parsed.data.shift_ids[0]!;
    const { data: wlRows, error: wlError } = await admin.rpc(
      "join_shift_waitlist",
      {
        p_org_id: org.id,
        p_event_id: event.id,
        p_shift_id: targetShiftId,
        p_person_id: personId,
        p_unsub_hash: unsubToken.tokenHash,
        p_unsub_key_ver: keyVersion,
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
      },
    );

    if (wlError) {
      logger.error("Public waitlist join RPC failed", {
        code: wlError.code ?? "unknown",
        message: wlError.message,
      });
      if (wlError.code === "P0002") {
        return NextResponse.json(
          { error: "That event or shift is no longer available.", code: "not_found" },
          { status: 404, headers: { "Cache-Control": "no-store" } },
        );
      }
      if (wlError.message?.includes("shift_has_open_spots")) {
        return NextResponse.json(
          {
            error: "This shift has open spots. Please sign up directly instead of joining the waitlist.",
            code: "shift_has_open_spots",
          },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        );
      }
      if (wlError.code === "P0001") {
        return NextResponse.json(
          {
            error: "The waitlist is not currently open for this shift.",
            code: "waitlist_unavailable",
          },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        {
          error: "We couldn't add you to the waitlist right now. Please try again.",
          code: "waitlist_failed",
        },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }

    const wlRow = wlRows?.[0];
    // Drain waitlist_joined strictly on a newly inserted waitlist row (skip already_waiting / already_rsvped).
    if (wlRow?.outcome === "waitlisted" && wlRow.outbox_id) {
      await scheduleOutboxDrain(wlRow.outbox_id);
    }

    // Identical anti-enumeration response for waitlisted / already_waiting / already_rsvped.
    return NextResponse.json(
      { ok: true, waitlisted: true, shift_id: targetShiftId },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  }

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
    if (
      rpcError.code === "P0001" &&
      rpcError.message?.includes("shift_waitlist_active")
    ) {
      return NextResponse.json(
        {
          error:
            "A waitlist is currently active for this shift. Please join the waitlist instead.",
          code: "shift_waitlist_active",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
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
    await scheduleOutboxDrain(row.outbox_id);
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
