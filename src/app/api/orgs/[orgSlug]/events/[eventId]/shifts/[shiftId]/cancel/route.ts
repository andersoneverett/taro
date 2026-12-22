import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { drainOutboxBatch } from "@/lib/email/outbox";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string; shiftId: string }>;
}

export async function POST(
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

  const admin = createSupabaseAdminClient();
  const { data: shift } = await admin
    .from("shifts")
    .select("id")
    .eq("id", shiftId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!shift) {
    return guard.applyCookies(
      NextResponse.json({ error: "Shift not found" }, { status: 404 }),
    );
  }

  const { data: rows, error } = await admin.rpc("cancel_shift", {
    p_org_id: guard.org.id,
    p_shift_id: shiftId,
  });

  if (error) {
    const status =
      error.code === "P0002"
        ? 404
        : error.code === "23514"
          ? 409
          : 400;
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status }),
    );
  }

  const result = rows?.[0] ?? {
    shift_id: shiftId,
    sequence: 0,
    cancelled_rsvp_count: 0,
    queued_outbox_count: 0,
  };

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "shift.cancelled",
    targetType: "shift",
    targetId: shiftId,
    metadata: {
      event_id: eventId,
      sequence: result.sequence,
      cancelled_rsvp_count: result.cancelled_rsvp_count,
      queued_outbox_count: result.queued_outbox_count,
    },
  });

  if (result.queued_outbox_count > 0) {
    try {
      // Cap immediate drain so bulk cancellations never stall the organizer's request.
      await drainOutboxBatch(Math.min(result.queued_outbox_count, 10));
    } catch {
      // Best-effort immediate drain; cron drains remaining rows.
    }
  }

  return guard.applyCookies(NextResponse.json({ result }, { status: 200 }));
}
