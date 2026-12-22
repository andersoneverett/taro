import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  // Admin (aal2) ONLY; allowed even when org is suspended.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const [
    { data: people, error: peopleErr },
    { data: events, error: eventsErr },
    { data: rsvps, error: rsvpsErr },
  ] = await Promise.all([
    admin
      .from("people")
      .select(
        "id, first_name, last_name, email, phone, reminders_opt_out, sms_consent, created_at",
      )
      .eq("org_id", guard.org.id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
    admin
      .from("events")
      .select("id, title")
      .eq("org_id", guard.org.id),
    admin
      .from("rsvps")
      .select(
        "id, person_id, event_id, shift_id, status, created_at, updated_at, shifts!inner(starts_at, ends_at)",
      )
      .eq("org_id", guard.org.id)
      .order("created_at", { ascending: true }),
  ]);

  if (peopleErr || eventsErr || rsvpsErr) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            peopleErr?.message ??
            eventsErr?.message ??
            rsvpsErr?.message ??
            "Failed to export people",
        },
        { status: 500 },
      ),
    );
  }

  const eventTitleMap = new Map((events ?? []).map((ev) => [ev.id, ev.title]));

  const rsvpsByPerson = new Map<
    string,
    Array<{
      id: string;
      event_id: string;
      event_title: string;
      shift_id: string;
      shift_starts_at: string;
      shift_ends_at: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>
  >();

  for (const row of rsvps ?? []) {
    const sh = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const list = rsvpsByPerson.get(row.person_id) ?? [];
    list.push({
      id: row.id,
      event_id: row.event_id,
      event_title: eventTitleMap.get(row.event_id) ?? "",
      shift_id: row.shift_id,
      shift_starts_at: sh.starts_at,
      shift_ends_at: sh.ends_at,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
    rsvpsByPerson.set(row.person_id, list);
  }

  const headers = [
    "person_id",
    "first_name",
    "last_name",
    "email",
    "phone",
    "reminders_opt_out",
    "sms_consent",
    "person_created_at",
    "rsvp_id",
    "event_id",
    "event_title",
    "shift_id",
    "shift_starts_at",
    "shift_ends_at",
    "rsvp_status",
    "rsvp_created_at",
    "rsvp_updated_at",
  ];

  const rows: Array<Array<string | boolean | null>> = [];
  for (const person of people ?? []) {
    const personRsvps = rsvpsByPerson.get(person.id) ?? [];
    if (personRsvps.length === 0) {
      rows.push([
        person.id,
        person.first_name,
        person.last_name,
        person.email,
        person.phone,
        person.reminders_opt_out,
        person.sms_consent,
        person.created_at,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
    } else {
      for (const rsvp of personRsvps) {
        rows.push([
          person.id,
          person.first_name,
          person.last_name,
          person.email,
          person.phone,
          person.reminders_opt_out,
          person.sms_consent,
          person.created_at,
          rsvp.id,
          rsvp.event_id,
          rsvp.event_title,
          rsvp.shift_id,
          rsvp.shift_starts_at,
          rsvp.shift_ends_at,
          rsvp.status,
          rsvp.created_at,
          rsvp.updated_at,
        ]);
      }
    }
  }

  const csv = serializeCsv(headers, rows);

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "export.people_csv",
    targetType: "org",
    targetId: guard.org.id,
    metadata: {
      people_count: people?.length ?? 0,
      row_count: rows.length,
      org_status: guard.org.status,
    },
  });

  return guard.applyCookies(
    new NextResponse(csv, {
      status: 200,
      headers: buildCsvDownloadHeaders(`${guard.org.slug}-people.csv`),
    }),
  );
}
