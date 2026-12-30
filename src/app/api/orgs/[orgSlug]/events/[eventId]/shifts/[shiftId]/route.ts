import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { drainOutboxBatch } from "@/lib/email/outbox";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import { preallocateManageTokens } from "@/lib/events/waitlist-promotion";
import { logger } from "@/lib/logger";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { patchShiftSchema } from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string; shiftId: string }>;
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId, shiftId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = patchShiftSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid shift update" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  // Verify shift belongs to (org_id, event_id) and is active (Edge Case #2).
  const { data: existingShift } = await admin
    .from("shifts")
    .select(
      "id, event_id, org_id, starts_at, ends_at, capacity, waitlist_enabled, status, sequence",
    )
    .eq("id", shiftId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existingShift) {
    return guard.applyCookies(
      NextResponse.json({ error: "Shift not found" }, { status: 404 }),
    );
  }

  const { data: parentEvent } = await admin
    .from("events")
    .select("id, status")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!parentEvent) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  if (parentEvent.status === "cancelled") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Cannot edit shifts on a canceled event",
          code: "event_cancelled",
        },
        { status: 409 },
      ),
    );
  }

  if (existingShift.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot edit a canceled shift", code: "shift_cancelled" },
        { status: 409 },
      ),
    );
  }

  const nextStartsAt = parsed.data.starts_at ?? existingShift.starts_at;
  const nextEndsAt = parsed.data.ends_at ?? existingShift.ends_at;
  if (Date.parse(nextEndsAt) <= Date.parse(nextStartsAt)) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Shift end time must be after start time" },
        { status: 400 },
      ),
    );
  }

  const timesChanged =
    Date.parse(nextStartsAt) !== Date.parse(existingShift.starts_at) ||
    Date.parse(nextEndsAt) !== Date.parse(existingShift.ends_at);

  let queuedOutboxCount = 0;
  let promotedOutboxIds: string[] = [];

  if (timesChanged) {
    const { data: rpcRows, error: rpcError } = await admin.rpc(
      "update_shift_times",
      {
        p_org_id: guard.org.id,
        p_shift_id: shiftId,
        p_starts_at: nextStartsAt,
        p_ends_at: nextEndsAt,
      },
    );
    if (rpcError) {
      logger.error("update_shift_times RPC failed", {
        route: "PATCH /api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]",
        pg_code: rpcError.code ?? "unknown",
        message: rpcError.message,
      });
      return guard.applyCookies(
        NextResponse.json(
          { error: "We couldn't update the shift times. Please try again." },
          { status: rpcError.code === "23514" ? 409 : 400 },
        ),
      );
    }
    queuedOutboxCount = rpcRows?.[0]?.queued_outbox_count ?? 0;
  }

  // Route capacity & waitlist_enabled updates through atomic update_shift_settings RPC.
  if (
    parsed.data.capacity !== undefined ||
    parsed.data.waitlist_enabled !== undefined
  ) {
    const capacityDelta =
      parsed.data.capacity !== undefined &&
      parsed.data.capacity !== null &&
      existingShift.capacity !== null &&
      parsed.data.capacity > existingShift.capacity
        ? parsed.data.capacity - existingShift.capacity
        : 0;
    const preallocatedTokens = preallocateManageTokens(
      Math.min(capacityDelta, 50),
    );

    const { data: settingsData, error: settingsError } = await admin.rpc(
      "update_shift_settings",
      {
        p_org_id: guard.org.id,
        p_actor_user_id: guard.auth.userId,
        p_actor_aal: guard.auth.aal ?? "aal1",
        p_event_id: eventId,
        p_shift_id: shiftId,
        p_capacity:
          parsed.data.capacity !== undefined && parsed.data.capacity !== null
            ? parsed.data.capacity
            : undefined,
        p_clear_capacity: parsed.data.capacity === null,
        p_waitlist_enabled: parsed.data.waitlist_enabled,
        p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
      },
    );

    if (settingsError) {
      logger.error("update_shift_settings RPC failed", {
        route: "PATCH /api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]",
        pg_code: settingsError.code ?? "unknown",
        message: settingsError.message,
      });
      if (settingsError.message?.includes("capacity_below_active_rsvps")) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "Shift capacity cannot be lowered below the number of volunteers already signed up.",
              code: "capacity_below_active_rsvps",
            },
            { status: 409 },
          ),
        );
      }
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "We couldn't update those shift settings. Please try again.",
            code: "shift_update_failed",
          },
          { status: settingsError.code === "P0001" ? 409 : 400 },
        ),
      );
    }

    const parsedSettings = settingsData as {
      promoted_outbox_ids?: string[];
    } | null;
    if (Array.isArray(parsedSettings?.promoted_outbox_ids)) {
      promotedOutboxIds = parsedSettings.promoted_outbox_ids;
    }
  }

  const { data: updatedShift } = await admin
    .from("shifts")
    .select(
      "id, event_id, org_id, starts_at, ends_at, capacity, waitlist_enabled, status, sequence, created_at",
    )
    .eq("id", shiftId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .single();

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "shift.updated",
    targetType: "shift",
    targetId: shiftId,
    metadata: {
      event_id: eventId,
      times_changed: timesChanged,
      capacity_changed: parsed.data.capacity !== undefined,
      waitlist_changed: parsed.data.waitlist_enabled !== undefined,
      queued_outbox_count: queuedOutboxCount,
      promoted_count: promotedOutboxIds.length,
    },
  });

  if (queuedOutboxCount > 0) {
    try {
      // Cap immediate drain so bulk shift edits never stall the organizer's request.
      await drainOutboxBatch(Math.min(queuedOutboxCount, 10));
    } catch {
      // Best-effort immediate drain; cron drains remaining rows.
    }
  }

  for (const outboxId of promotedOutboxIds) {
    await scheduleOutboxDrain(outboxId);
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        shift: updatedShift,
        queued_outbox_count: queuedOutboxCount,
        promoted_count: promotedOutboxIds.length,
      },
      { status: 200 },
    ),
  );
}
