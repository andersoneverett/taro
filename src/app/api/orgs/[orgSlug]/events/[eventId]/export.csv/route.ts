import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { todayInTimeZone } from "@/lib/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

const shiftIdQuerySchema = z.string().uuid("Invalid shiftId query parameter");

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

  const rawShiftId = request.nextUrl.searchParams.get("shiftId");
  let shiftId: string | null = null;
  if (rawShiftId) {
    const parsedShiftId = shiftIdQuerySchema.safeParse(rawShiftId);
    if (!parsedShiftId.success) {
      return guard.applyCookies(
        NextResponse.json(
          { error: parsedShiftId.error.issues[0]?.message ?? "Invalid shiftId" },
          { status: 400 },
        ),
      );
    }
    shiftId = parsedShiftId.data;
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

  if (shiftId) {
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
  }

  let query = admin
    .from("rsvps")
    .select(
      "id, shift_id, status, created_at, updated_at, shifts!inner(starts_at, ends_at, status), people!rsvps_person_id_org_id_fkey!inner(first_name, last_name, email, phone, reminders_opt_out)",
    )
    .eq("org_id", guard.org.id)
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });

  if (shiftId) {
    query = query.eq("shift_id", shiftId);
  }

  const { data: rsvps, error } = await query;
  if (error) {
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status: 500 }),
    );
  }

  /**
   * Event Roster CSV columns:
   * - event_title: Published event title
   * - shift_id / shift_starts_at / shift_ends_at / shift_status: Shift identifier, ISO-8601 UTC window, and status
   * - rsvp_id / rsvp_status / rsvp_created_at / rsvp_updated_at: RSVP record identifier, attendance status, and timestamps
   * - first_name / last_name / email / phone / reminders_opt_out: Supporter contact details and reminder opt-out flag
   */
  const headers = [
    "event_title",
    "shift_id",
    "shift_starts_at",
    "shift_ends_at",
    "shift_status",
    "rsvp_id",
    "rsvp_status",
    "first_name",
    "last_name",
    "email",
    "phone",
    "reminders_opt_out",
    "rsvp_created_at",
    "rsvp_updated_at",
  ];

  const rows = (rsvps ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const person = Array.isArray(row.people) ? row.people[0]! : row.people;
    return [
      event.title,
      row.shift_id,
      shift.starts_at,
      shift.ends_at,
      shift.status,
      row.id,
      row.status,
      person.first_name,
      person.last_name,
      person.email,
      person.phone,
      person.reminders_opt_out,
      row.created_at,
      row.updated_at,
    ];
  });

  const csv = serializeCsv(headers, rows);

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "export.roster_csv",
    targetType: "event",
    targetId: eventId,
    metadata: {
      shift_id: shiftId,
      row_count: rows.length,
    },
  });

  const eventSlug = event.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "event";
  const todayStr = todayInTimeZone(guard.org.timezone);
  const filename = shiftId
    ? `${guard.org.slug}-${eventSlug}-shift-roster-${todayStr}.csv`
    : `${guard.org.slug}-${eventSlug}-roster-${todayStr}.csv`;

  return guard.applyCookies(
    new NextResponse(csv, {
      status: 200,
      headers: buildCsvDownloadHeaders(filename),
    }),
  );
}
