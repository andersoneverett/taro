import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { todayInTimeZone } from "@/lib/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const EXPORT_PAGE_SIZE = 1000;

async function fetchAllPages<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const all: T[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await fetchPage(
      offset,
      offset + EXPORT_PAGE_SIZE - 1,
    );
    if (error) {
      return { data: [], error };
    }
    const batch = data ?? [];
    all.push(...batch);
    if (batch.length < EXPORT_PAGE_SIZE) {
      break;
    }
    offset += EXPORT_PAGE_SIZE;
  }
  return { data: all, error: null };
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
    { data: externalIds, error: externalIdsErr },
  ] = await Promise.all([
    fetchAllPages((from, to) =>
      admin
        .from("people")
        .select(
          "id, first_name, last_name, email, phone, reminders_opt_out, sms_consent, created_at, source_code, ward_precinct, pipeline_stage, do_not_call, do_not_contact, bad_email, bad_phone, preferred_contact_method",
        )
        .eq("org_id", guard.org.id)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      admin
        .from("events")
        .select("id, title")
        .eq("org_id", guard.org.id)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      admin
        .from("rsvps")
        .select(
          "id, person_id, event_id, shift_id, status, created_at, updated_at, shifts!inner(starts_at, ends_at)",
        )
        .eq("org_id", guard.org.id)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      admin
        .from("person_external_ids")
        .select("person_id, system, external_id")
        .eq("org_id", guard.org.id)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  if (peopleErr || eventsErr || rsvpsErr || externalIdsErr) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            peopleErr?.message ??
            eventsErr?.message ??
            rsvpsErr?.message ??
            externalIdsErr?.message ??
            "Failed to export people",
        },
        { status: 500 },
      ),
    );
  }

  const eventTitleMap = new Map(events.map((ev) => [ev.id, ev.title]));

  const externalIdsByPerson = new Map<
    string,
    {
      van: string | null;
      actblue: string | null;
      action_network: string | null;
      ngp: string | null;
    }
  >();
  for (const ext of externalIds) {
    const entry = externalIdsByPerson.get(ext.person_id) ?? {
      van: null,
      actblue: null,
      action_network: null,
      ngp: null,
    };
    if (
      ext.system === "van" ||
      ext.system === "actblue" ||
      ext.system === "action_network" ||
      ext.system === "ngp"
    ) {
      entry[ext.system] = ext.external_id;
    }
    externalIdsByPerson.set(ext.person_id, entry);
  }

  const attendedShiftsByPerson = new Map<string, Set<string>>();
  const noShowShiftsByPerson = new Map<string, Set<string>>();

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

  for (const row of rsvps) {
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

    if (row.status === "attended") {
      const set = attendedShiftsByPerson.get(row.person_id) ?? new Set<string>();
      set.add(row.shift_id);
      attendedShiftsByPerson.set(row.person_id, set);
    } else if (row.status === "no_show") {
      const set = noShowShiftsByPerson.get(row.person_id) ?? new Set<string>();
      set.add(row.shift_id);
      noShowShiftsByPerson.set(row.person_id, set);
    }
  }

  /**
   * Supporters CSV columns (one row per supporter-RSVP, or one row with blank RSVP columns if no RSVPs):
   * - Identity & contact: person_id, first_name, last_name, email, phone, reminders_opt_out, sms_consent, person_created_at
   * - RSVP history: rsvp_id, event_id, event_title, shift_id, shift_starts_at, shift_ends_at, rsvp_status, rsvp_created_at, rsvp_updated_at
   * - Organizing & contact preferences: source_code, ward_precinct, pipeline_stage, do_not_call, do_not_contact, bad_email, bad_phone, preferred_contact_method
   * - External system IDs: van_id, actblue_id, action_network_id, ngp_id
   * - Attendance summary: attended_count, no_show_count, show_rate (0–1 ratio when attended + no_show > 0, blank otherwise)
   */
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
    "source_code",
    "ward_precinct",
    "pipeline_stage",
    "do_not_call",
    "do_not_contact",
    "bad_email",
    "bad_phone",
    "preferred_contact_method",
    "van_id",
    "actblue_id",
    "action_network_id",
    "ngp_id",
    "attended_count",
    "no_show_count",
    "show_rate",
  ];

  const rows: Array<Array<string | number | boolean | null>> = [];
  for (const person of people) {
    const ext = externalIdsByPerson.get(person.id);
    const attendedCount = attendedShiftsByPerson.get(person.id)?.size ?? 0;
    const noShowCount = noShowShiftsByPerson.get(person.id)?.size ?? 0;
    const denom = attendedCount + noShowCount;
    const showRate =
      denom > 0 ? Number((attendedCount / denom).toFixed(4)) : null;
    const c15Cols: Array<string | number | boolean | null> = [
      person.source_code,
      person.ward_precinct,
      person.pipeline_stage,
      person.do_not_call,
      person.do_not_contact,
      person.bad_email,
      person.bad_phone,
      person.preferred_contact_method,
      ext?.van ?? null,
      ext?.actblue ?? null,
      ext?.action_network ?? null,
      ext?.ngp ?? null,
      attendedCount,
      noShowCount,
      showRate,
    ];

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
        ...c15Cols,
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
          ...c15Cols,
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
      people_count: people.length,
      row_count: rows.length,
      org_status: guard.org.status,
    },
  });

  const todayStr = todayInTimeZone(guard.org.timezone);
  return guard.applyCookies(
    new NextResponse(csv, {
      status: 200,
      headers: buildCsvDownloadHeaders(
        `${guard.org.slug}-supporters-${todayStr}.csv`,
      ),
    }),
  );
}
