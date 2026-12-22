import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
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
    .select("id, status")
    .eq("id", shiftId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!shift) {
    return guard.applyCookies(
      NextResponse.json({ error: "Shift not found" }, { status: 404 }),
    );
  }

  if (shift.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot mark no-shows on a cancelled shift", code: "shift_cancelled" },
        { status: 409 },
      ),
    );
  }

  const { data: updated, error } = await admin
    .from("rsvps")
    .update({
      status: "no_show",
      updated_at: new Date().toISOString(),
    })
    .eq("org_id", guard.org.id)
    .eq("event_id", eventId)
    .eq("shift_id", shiftId)
    .eq("status", "confirmed")
    .select("id");

  if (error) {
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status: 400 }),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        shift_id: shiftId,
        updated_count: updated?.length ?? 0,
      },
      { status: 200 },
    ),
  );
}
