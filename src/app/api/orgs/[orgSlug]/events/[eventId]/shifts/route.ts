import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { createShiftSchema } from "@/lib/validation/event";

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = createShiftSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid shift input" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, status")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!event) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  if (event.status === "cancelled") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cannot add shifts to a cancelled event", code: "event_cancelled" },
        { status: 409 },
      ),
    );
  }

  const { data: shift, error } = await admin
    .from("shifts")
    .insert({
      event_id: event.id,
      org_id: guard.org.id,
      starts_at: parsed.data.starts_at,
      ends_at: parsed.data.ends_at,
      capacity: parsed.data.capacity,
      status: "active",
      sequence: 0,
    })
    .select(
      "id, event_id, org_id, starts_at, ends_at, capacity, status, sequence, created_at",
    )
    .single();

  if (error || !shift) {
    return guard.applyCookies(
      NextResponse.json(
        { error: error?.message ?? "Failed to create shift" },
        { status: 400 },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "shift.created",
    targetType: "shift",
    targetId: shift.id,
    metadata: { event_id: event.id },
  });

  return guard.applyCookies(NextResponse.json({ shift }, { status: 201 }));
}
