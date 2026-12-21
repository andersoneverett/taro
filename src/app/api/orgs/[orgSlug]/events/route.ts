import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { createEventSchema } from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: events, error } = await admin
    .from("events")
    .select(
      "id, org_id, created_by, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, created_at, updated_at, event_private_details(join_url), shifts(id, event_id, org_id, starts_at, ends_at, capacity, status, sequence, created_at)",
    )
    .eq("org_id", guard.org.id)
    .order("created_at", { ascending: false });

  if (error) {
    return guard.applyCookies(
      NextResponse.json({ error: "Failed to load events" }, { status: 500 }),
    );
  }

  const normalized = (events ?? []).map((event) => {
    const priv = Array.isArray(event.event_private_details)
      ? event.event_private_details[0]
      : event.event_private_details;
    const sortedShifts = [...(event.shifts ?? [])].sort(
      (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at),
    );
    return {
      id: event.id,
      org_id: event.org_id,
      created_by: event.created_by,
      title: event.title,
      description: event.description,
      event_type: event.event_type,
      location_type: event.location_type,
      address_text: event.address_text,
      address_public: event.address_public,
      join_url: priv?.join_url ?? null,
      visibility: event.visibility,
      status: event.status,
      host_name: event.host_name,
      created_at: event.created_at,
      updated_at: event.updated_at,
      shifts: sortedShifts,
    };
  });

  return guard.applyCookies(
    NextResponse.json(
      { events: normalized },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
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

  const parsed = createEventSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid event payload",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: eventRow, error: eventError } = await admin
    .from("events")
    .insert({
      org_id: guard.org.id,
      created_by: guard.auth.userId,
      title: parsed.data.title,
      description: parsed.data.description,
      event_type: parsed.data.event_type,
      location_type: parsed.data.location_type,
      address_text: parsed.data.address_text,
      address_public: parsed.data.address_public,
      visibility: parsed.data.visibility,
      status: parsed.data.status,
      host_name: parsed.data.host_name,
    })
    .select(
      "id, org_id, created_by, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, created_at, updated_at",
    )
    .single();

  if (eventError || !eventRow) {
    return guard.applyCookies(
      NextResponse.json(
        { error: eventError?.message ?? "Failed to create event" },
        { status: 400 },
      ),
    );
  }

  if (parsed.data.join_url) {
    const { error: privError } = await admin
      .from("event_private_details")
      .insert({
        event_id: eventRow.id,
        org_id: guard.org.id,
        join_url: parsed.data.join_url,
      });
    if (privError) {
      await admin.from("events").delete().eq("id", eventRow.id);
      return guard.applyCookies(
        NextResponse.json(
          { error: privError.message ?? "Failed to save event join URL" },
          { status: 400 },
        ),
      );
    }
  }

  let createdShifts: Array<{
    id: string;
    event_id: string;
    org_id: string;
    starts_at: string;
    ends_at: string;
    capacity: number | null;
    status: string;
    sequence: number;
    created_at: string;
  }> = [];

  if (parsed.data.shifts.length > 0) {
    const { data: shiftRows, error: shiftError } = await admin
      .from("shifts")
      .insert(
        parsed.data.shifts.map((shift) => ({
          event_id: eventRow.id,
          org_id: guard.org.id,
          starts_at: shift.starts_at,
          ends_at: shift.ends_at,
          capacity: shift.capacity,
          status: "active",
          sequence: 0,
        })),
      )
      .select(
        "id, event_id, org_id, starts_at, ends_at, capacity, status, sequence, created_at",
      );

    if (shiftError) {
      await admin.from("events").delete().eq("id", eventRow.id);
      return guard.applyCookies(
        NextResponse.json(
          { error: shiftError.message ?? "Failed to create event shifts" },
          { status: 400 },
        ),
      );
    }
    createdShifts = shiftRows ?? [];
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "event.created",
    targetType: "event",
    targetId: eventRow.id,
    metadata: {
      status: eventRow.status,
      visibility: eventRow.visibility,
      location_type: eventRow.location_type,
      shift_count: createdShifts.length,
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        event: {
          ...eventRow,
          join_url: parsed.data.join_url,
          shifts: createdShifts,
        },
      },
      { status: 201 },
    ),
  );
}
