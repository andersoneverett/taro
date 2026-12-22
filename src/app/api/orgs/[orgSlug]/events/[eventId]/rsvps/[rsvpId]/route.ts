import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateAttendanceSchema } from "@/lib/validation/checkin";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string; rsvpId: string }>;
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId, rsvpId } = await context.params;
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

  const parsed = updateAttendanceSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid attendance status" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("rsvps")
    .select("id, shift_id, event_id, org_id, status, shifts!inner(id, status)")
    .eq("id", rsvpId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json({ error: "RSVP not found" }, { status: 404 }),
    );
  }

  if (existing.status === "cancelled") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot update attendance on a cancelled RSVP", code: "rsvp_cancelled" },
        { status: 409 },
      ),
    );
  }

  const shift = Array.isArray(existing.shifts)
    ? existing.shifts[0]
    : existing.shifts;
  if (!shift || shift.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot update attendance on a cancelled shift", code: "shift_cancelled" },
        { status: 409 },
      ),
    );
  }

  const { data: updated, error } = await admin
    .from("rsvps")
    .update({
      status: parsed.data.status,
      updated_at: new Date().toISOString(),
    })
    .eq("id", rsvpId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .neq("status", "cancelled")
    .select("id, shift_id, person_id, status, created_at, updated_at")
    .single();

  if (error || !updated) {
    return guard.applyCookies(
      NextResponse.json(
        { error: error?.message ?? "Failed to update attendance" },
        { status: 400 },
      ),
    );
  }

  return guard.applyCookies(NextResponse.json({ rsvp: updated }, { status: 200 }));
}
