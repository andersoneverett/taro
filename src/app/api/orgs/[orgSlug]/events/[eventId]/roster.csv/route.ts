import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { todayInTimeZone } from "@/lib/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const shiftIdQuerySchema = z.string().uuid("Invalid shiftId query parameter");

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  // Strictly org staff only — Platform Admin is flat-denied 403.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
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
          { status: 400, headers: NO_STORE },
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
      NextResponse.json(
        { error: "Event not found." },
        { status: 404, headers: NO_STORE },
      ),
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
        NextResponse.json(
          { error: "Shift not found." },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
  }

  let rsvpQuery = admin
    .from("rsvps")
    .select(
      "id, shift_id, status, created_at, updated_at, shifts!inner(starts_at, ends_at, status), people!rsvps_person_id_org_id_fkey!inner(first_name, last_name, email, phone, reminders_opt_out)",
    )
    .eq("org_id", guard.org.id)
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });

  let waitlistQuery = admin
    .from("shift_waitlist_entries")
    .select(
      "id, shift_id, status, created_at, updated_at, shifts!inner(starts_at, ends_at, status), people!shift_waitlist_entries_person_id_org_id_fkey!inner(first_name, last_name, email, phone, reminders_opt_out)",
    )
    .eq("org_id", guard.org.id)
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });

  if (shiftId) {
    rsvpQuery = rsvpQuery.eq("shift_id", shiftId);
    waitlistQuery = waitlistQuery.eq("shift_id", shiftId);
  }

  const [rsvpsRes, waitlistRes] = await Promise.all([rsvpQuery, waitlistQuery]);
  if (rsvpsRes.error || waitlistRes.error) {
    logger.error("Failed to export event roster CSV", {
      route: "GET /api/orgs/[orgSlug]/events/[eventId]/roster.csv",
      rsvp_err: rsvpsRes.error?.code,
      waitlist_err: waitlistRes.error?.code,
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Unable to export event roster right now." },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const headers = [
    "row_type",
    "event_title",
    "shift_id",
    "shift_starts_at",
    "shift_ends_at",
    "shift_status",
    "record_id",
    "status",
    "first_name",
    "last_name",
    "email",
    "phone",
    "reminders_opt_out",
    "created_at",
    "updated_at",
  ];

  const rsvpRows = (rsvpsRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const person = Array.isArray(row.people) ? row.people[0]! : row.people;
    return [
      "rsvp",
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

  const waitlistRows = (waitlistRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const person = Array.isArray(row.people) ? row.people[0]! : row.people;
    return [
      "waitlist",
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

  const rows = [...rsvpRows, ...waitlistRows];
  const csv = serializeCsv(headers, rows);

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "export.roster_csv",
    targetType: "event",
    targetId: eventId,
    metadata: {
      shift_id: shiftId,
      rsvp_count: rsvpRows.length,
      waitlist_count: waitlistRows.length,
      row_count: rows.length,
    },
  });

  const dateStamp = todayInTimeZone(guard.org.timezone);
  const response = new NextResponse(csv, {
    status: 200,
    headers: buildCsvDownloadHeaders(`${event.title}-roster-${dateStamp}.csv`),
  });
  return guard.applyCookies(response);
}
