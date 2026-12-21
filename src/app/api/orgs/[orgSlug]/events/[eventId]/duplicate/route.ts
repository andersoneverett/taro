import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { shiftEventShiftsByDays } from "@/lib/dates/dst";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { duplicateEventSchema } from "@/lib/validation/event";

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

  const parsed = duplicateEventSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid day_offset" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: sourceEvent } = await admin
    .from("events")
    .select("id")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!sourceEvent) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  // Only duplicate active shifts, shifted DST-safely in the org's IANA timezone.
  const { data: activeShifts, error: shiftsError } = await admin
    .from("shifts")
    .select("starts_at, ends_at, capacity")
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .eq("status", "active")
    .order("starts_at", { ascending: true });

  if (shiftsError) {
    return guard.applyCookies(
      NextResponse.json({ error: "Failed to load source shifts" }, { status: 500 }),
    );
  }

  const shifted = shiftEventShiftsByDays(
    activeShifts ?? [],
    guard.org.timezone,
    parsed.data.day_offset,
  );

  const { data: newEventId, error: rpcError } = await admin.rpc(
    "duplicate_event",
    {
      p_org_id: guard.org.id,
      p_event_id: eventId,
      p_actor_id: guard.auth.userId,
      p_new_shifts: shifted as unknown as Json,
    },
  );

  if (rpcError || !newEventId) {
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError?.message ?? "Failed to duplicate event" },
        { status: 400 },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "event.duplicated",
    targetType: "event",
    targetId: newEventId,
    metadata: {
      source_event_id: eventId,
      day_offset: parsed.data.day_offset,
      shift_count: shifted.length,
    },
  });

  const { data: duplicated } = await admin
    .from("events")
    .select(
      "id, org_id, created_by, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, created_at, updated_at, event_private_details(join_url), shifts(id, event_id, org_id, starts_at, ends_at, capacity, status, sequence, created_at)",
    )
    .eq("id", newEventId)
    .eq("org_id", guard.org.id)
    .single();

  const priv = duplicated
    ? Array.isArray(duplicated.event_private_details)
      ? duplicated.event_private_details[0]
      : duplicated.event_private_details
    : null;

  return guard.applyCookies(
    NextResponse.json(
      {
        eventId: newEventId,
        event: duplicated
          ? {
              ...duplicated,
              join_url: priv?.join_url ?? null,
            }
          : null,
      },
      { status: 201 },
    ),
  );
}
