import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { drainOutboxBatch } from "@/lib/email/outbox";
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
    .select("id, event_id, org_id, starts_at, ends_at, capacity, status, sequence")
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
        { error: "Cannot edit shifts on a cancelled event", code: "event_cancelled" },
        { status: 409 },
      ),
    );
  }

  if (existingShift.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot edit a cancelled shift", code: "shift_cancelled" },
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
      return guard.applyCookies(
        NextResponse.json(
          { error: rpcError.message },
          { status: rpcError.code === "23514" ? 409 : 400 },
        ),
      );
    }
    queuedOutboxCount = rpcRows?.[0]?.queued_outbox_count ?? 0;
  }

  // Capacity updates are allowed to drop below existing signups without cancelling RSVPs.
  if (parsed.data.capacity !== undefined) {
    const { error: capError } = await admin
      .from("shifts")
      .update({ capacity: parsed.data.capacity })
      .eq("id", shiftId)
      .eq("event_id", eventId)
      .eq("org_id", guard.org.id)
      .eq("status", "active");

    if (capError) {
      return guard.applyCookies(
        NextResponse.json({ error: capError.message }, { status: 400 }),
      );
    }
  }

  const { data: updatedShift } = await admin
    .from("shifts")
    .select(
      "id, event_id, org_id, starts_at, ends_at, capacity, status, sequence, created_at",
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
      queued_outbox_count: queuedOutboxCount,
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

  return guard.applyCookies(
    NextResponse.json(
      { shift: updatedShift, queued_outbox_count: queuedOutboxCount },
      { status: 200 },
    ),
  );
}
