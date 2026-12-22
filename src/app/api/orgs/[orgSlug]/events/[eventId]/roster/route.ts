import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, title, status")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!event) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  const [{ data: shifts, error: shiftsErr }, { data: rsvps, error: rsvpsErr }] =
    await Promise.all([
      admin
        .from("shifts")
        .select("id, starts_at, ends_at, capacity, status, sequence")
        .eq("event_id", eventId)
        .eq("org_id", guard.org.id)
        .order("starts_at", { ascending: true }),
      admin
        .from("rsvps")
        .select(
          "id, shift_id, person_id, status, created_at, updated_at, people!rsvps_person_id_org_id_fkey!inner(id, first_name, last_name, email, phone, reminders_opt_out)",
        )
        .eq("event_id", eventId)
        .eq("org_id", guard.org.id)
        .order("created_at", { ascending: true }),
    ]);

  if (shiftsErr || rsvpsErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: shiftsErr?.message ?? rsvpsErr?.message ?? "Failed to load roster" },
        { status: 500 },
      ),
    );
  }

  const formattedRsvps = (rsvps ?? []).map((row) => {
    const person = Array.isArray(row.people) ? row.people[0]! : row.people;
    return {
      id: row.id,
      shift_id: row.shift_id,
      person_id: row.person_id,
      status: row.status as "confirmed" | "cancelled" | "attended" | "no_show",
      created_at: row.created_at,
      updated_at: row.updated_at,
      person: {
        id: person.id,
        first_name: person.first_name,
        last_name: person.last_name,
        email: person.email,
        phone: person.phone,
        reminders_opt_out: person.reminders_opt_out,
      },
    };
  });

  return guard.applyCookies(
    NextResponse.json(
      { event, shifts: shifts ?? [], rsvps: formattedRsvps },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
