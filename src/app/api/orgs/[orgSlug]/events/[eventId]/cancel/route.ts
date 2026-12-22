import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { drainOutboxBatch } from "@/lib/email/outbox";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: rows, error } = await admin.rpc("cancel_event", {
    p_org_id: guard.org.id,
    p_event_id: eventId,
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
    event_id: eventId,
    cancelled_shift_count: 0,
    cancelled_rsvp_count: 0,
    queued_outbox_count: 0,
  };

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "event.cancelled",
    targetType: "event",
    targetId: eventId,
    metadata: {
      cancelled_shift_count: result.cancelled_shift_count,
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
