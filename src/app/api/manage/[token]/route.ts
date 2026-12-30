import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError, mapPostgresError } from "@/lib/api/errors";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import { getServerEnv } from "@/lib/env";
import {
  preallocateManageTokens,
  schedulePendingWaitlistPromotionDrains,
} from "@/lib/events/waitlist-promotion";
import { resolveManageTokenContext } from "@/lib/manage-token";
import type { Json } from "@/lib/supabase/database.types";
import {
  FIFTEEN_MINUTES_SECONDS,
  MANAGE_IP_LIMIT,
  buildIpRateLimitKey,
  enforceRateLimit,
  getClientIp,
} from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { hashRawToken } from "@/lib/tokens";
import {
  cancelRsvpSchema,
  changeRsvpShiftsSchema,
} from "@/lib/validation/rsvp";

const TOKEN_HEADERS: HeadersInit = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

interface RouteContext {
  params: Promise<{ token: string }>;
}

async function checkManageRateLimit(
  request: NextRequest,
): Promise<NextResponse | null> {
  const allowed = await enforceRateLimit({
    key: buildIpRateLimitKey("manage_ip", getClientIp(request)),
    limit: MANAGE_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please try again later.", code: "rate_limited" },
      { status: 429, headers: TOKEN_HEADERS },
    );
  }
  return null;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const rateLimitRes = await checkManageRateLimit(request);
  if (rateLimitRes) {
    return rateLimitRes;
  }

  const { token } = await context.params;
  const ctx = await resolveManageTokenContext(token);
  if (!ctx.ok) {
    const status = ctx.reason === "expired" || ctx.reason === "revoked" ? 410 : 404;
    return NextResponse.json(
      { error: "Manage link unavailable", code: ctx.reason },
      { status, headers: TOKEN_HEADERS },
    );
  }

  return NextResponse.json(
    {
      org: ctx.org,
      event: ctx.event,
      person: ctx.person,
      shifts: ctx.shifts,
      rsvps: ctx.rsvps,
    },
    { status: 200, headers: TOKEN_HEADERS },
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const rateLimitRes = await checkManageRateLimit(request);
  if (rateLimitRes) {
    return rateLimitRes;
  }

  const { token } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const parsed = changeRsvpShiftsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: humanizeZodError(parsed.error, "Please select a valid shift.") },
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const admin = createSupabaseAdminClient();
  const minKeyVer = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  const tokenHash = hashRawToken(token.trim());
  const { data: tokenMeta } = await admin
    .from("event_manage_tokens")
    .select("org_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  const preallocatedTokens = preallocateManageTokens(
    Math.min(20, Math.max(1, parsed.data.target_shift_ids.length)),
  );
  const { data: rows, error } = await admin.rpc("change_rsvp_shifts", {
    p_manage_token_hash: tokenHash,
    p_min_key_ver: minKeyVer,
    p_target_shift_ids: parsed.data.target_shift_ids,
    p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
  });

  if (error) {
    if (
      error.code === "P0001" &&
      error.message?.includes("shift_waitlist_active")
    ) {
      return NextResponse.json(
        {
          error:
            "A waitlist is currently active for that shift, so you cannot switch into it directly.",
          code: "shift_waitlist_active",
        },
        { status: 409, headers: TOKEN_HEADERS },
      );
    }
    const mapped = mapPostgresError(error, {
      route: "PATCH /api/manage/[token]",
      fallbackMessage: "We couldn't update your shift right now. Please try again.",
    });
    if (error.code === "23514") {
      return NextResponse.json(
        {
          error: "This manage link is no longer active or the shift can no longer be changed.",
          code: "link_inactive",
        },
        { status: 410, headers: TOKEN_HEADERS },
      );
    }
    if (error.code === "P0002") {
      return NextResponse.json(
        { error: "That shift or manage link could not be found.", code: "not_found" },
        { status: 404, headers: TOKEN_HEADERS },
      );
    }
    return NextResponse.json(
      { error: mapped.error, code: mapped.code },
      { status: mapped.status, headers: TOKEN_HEADERS },
    );
  }

  const row = rows?.[0];
  if (row?.outcome === "shift_full") {
    return NextResponse.json(
      { error: "That shift is already full.", code: "shift_full" },
      { status: 409, headers: TOKEN_HEADERS },
    );
  }

  if (row?.outbox_id) {
    await scheduleOutboxDrain(row.outbox_id);
  }
  if (tokenMeta?.org_id) {
    await schedulePendingWaitlistPromotionDrains(tokenMeta.org_id);
  }

  return NextResponse.json(
    { ok: true, active_shift_ids: row?.active_shift_ids ?? [] },
    { status: 200, headers: TOKEN_HEADERS },
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const rateLimitRes = await checkManageRateLimit(request);
  if (rateLimitRes) {
    return rateLimitRes;
  }

  const { token } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const parsed = cancelRsvpSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: humanizeZodError(parsed.error, "Please choose a valid shift to cancel.") },
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const admin = createSupabaseAdminClient();
  const minKeyVer = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  const tokenHash = hashRawToken(token.trim());
  const { data: tokenMeta } = await admin
    .from("event_manage_tokens")
    .select("org_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  const preallocatedTokens = preallocateManageTokens(1);
  const { data: rows, error } = await admin.rpc("cancel_rsvp", {
    p_manage_token_hash: tokenHash,
    p_min_key_ver: minKeyVer,
    p_shift_id: parsed.data.shift_id,
    p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
  });

  if (error) {
    const mapped = mapPostgresError(error, {
      route: "DELETE /api/manage/[token]",
      fallbackMessage: "We couldn't cancel your shift right now. Please try again.",
    });
    if (error.code === "23514") {
      return NextResponse.json(
        {
          error: "This manage link is no longer active or the shift can no longer be canceled.",
          code: "link_inactive",
        },
        { status: 410, headers: TOKEN_HEADERS },
      );
    }
    if (error.code === "P0002") {
      return NextResponse.json(
        { error: "That shift or manage link could not be found.", code: "not_found" },
        { status: 404, headers: TOKEN_HEADERS },
      );
    }
    return NextResponse.json(
      { error: mapped.error, code: mapped.code },
      { status: mapped.status, headers: TOKEN_HEADERS },
    );
  }

  const row = rows?.[0];
  if (row?.outbox_id) {
    await scheduleOutboxDrain(row.outbox_id);
  }
  if (tokenMeta?.org_id) {
    await schedulePendingWaitlistPromotionDrains(tokenMeta.org_id, [
      parsed.data.shift_id,
    ]);
  }

  return NextResponse.json(
    { ok: true, cancelled_rsvp_id: row?.cancelled_rsvp_id ?? null },
    { status: 200, headers: TOKEN_HEADERS },
  );
}
