import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { fieldLogExportQuerySchema } from "@/lib/validation/win-plan";
import { todayInTimeZone } from "@/lib/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const EXPORT_PAGE_SIZE = 500;

interface FieldLogExportRow {
  id: string;
  event_id: string | null;
  shift_id: string | null;
  activity_date: string;
  activity_type: string;
  volunteers_attended: number;
  attempts: number;
  contacts: number;
  support_ids: number;
  notes: string;
  created_at: string;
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

  const sp = request.nextUrl.searchParams;
  const parsed = fieldLogExportQuerySchema.safeParse({
    from: sp.get("from") || undefined,
    to: sp.get("to") || undefined,
    activityType: sp.get("activityType") || undefined,
    eventId: sp.get("eventId") || undefined,
  });

  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid CSV export filter params",
        },
        { status: 422, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const filters = parsed.data;
  const admin = createSupabaseAdminClient();
  const allRows: FieldLogExportRow[] = [];

  for (let offset = 0; ; offset += EXPORT_PAGE_SIZE) {
    let pageQuery = admin
      .from("field_log")
      .select(
        "id, event_id, shift_id, activity_date, activity_type, volunteers_attended, attempts, contacts, support_ids, notes, created_at",
      )
      .eq("org_id", guard.org.id)
      .order("activity_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + EXPORT_PAGE_SIZE - 1);

    if (filters.from) {
      pageQuery = pageQuery.gte("activity_date", filters.from);
    }
    if (filters.to) {
      pageQuery = pageQuery.lte("activity_date", filters.to);
    }
    if (filters.activityType) {
      pageQuery = pageQuery.eq("activity_type", filters.activityType);
    }
    if (filters.eventId) {
      pageQuery = pageQuery.eq("event_id", filters.eventId);
    }

    const { data: page, error } = await pageQuery;
    if (error) {
      return guard.applyCookies(
        NextResponse.json(
          { error: error.message },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    const batch = page ?? [];
    allRows.push(...batch);
    if (batch.length < EXPORT_PAGE_SIZE) {
      break;
    }
  }

  const eventIds = [
    ...new Set(
      allRows.map((r) => r.event_id).filter((id): id is string => Boolean(id)),
    ),
  ];
  const shiftIds = [
    ...new Set(
      allRows.map((r) => r.shift_id).filter((id): id is string => Boolean(id)),
    ),
  ];

  const [{ data: events }, { data: shifts }] = await Promise.all([
    eventIds.length > 0
      ? admin
          .from("events")
          .select("id, title")
          .eq("org_id", guard.org.id)
          .in("id", eventIds)
      : Promise.resolve({ data: [] as Array<{ id: string; title: string }> }),
    shiftIds.length > 0
      ? admin
          .from("shifts")
          .select("id, starts_at")
          .eq("org_id", guard.org.id)
          .in("id", shiftIds)
      : Promise.resolve({ data: [] as Array<{ id: string; starts_at: string }> }),
  ]);

  const eventTitleMap = new Map((events ?? []).map((e) => [e.id, e.title]));
  const shiftStartMap = new Map((shifts ?? []).map((s) => [s.id, s.starts_at]));

  /**
   * Field Log CSV columns:
   * - id / activity_date / activity_type / created_at: Entry identifier, local campaign date (YYYY-MM-DD), activity category, and UTC timestamp
   * - volunteers_attended / attempts / contacts / support_ids: Reported field metrics for the session
   * - event_title / shift_starts_at: Linked event title and shift start (UTC) when attached to an event
   * - notes: Free-text organizer notes
   */
  const headers = [
    "id",
    "activity_date",
    "activity_type",
    "volunteers_attended",
    "attempts",
    "contacts",
    "support_ids",
    "event_title",
    "shift_starts_at",
    "notes",
    "created_at",
  ];

  const csvRows = allRows.map((row) => [
    row.id,
    row.activity_date,
    row.activity_type,
    row.volunteers_attended,
    row.attempts,
    row.contacts,
    row.support_ids,
    row.event_id ? (eventTitleMap.get(row.event_id) ?? "") : "",
    row.shift_id ? (shiftStartMap.get(row.shift_id) ?? "") : "",
    row.notes,
    row.created_at,
  ]);

  const csv = serializeCsv(headers, csvRows);

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "field_log.exported",
    targetType: "field_log",
    targetId: guard.org.id,
    metadata: {
      row_count: allRows.length,
      filters: {
        from: filters.from ?? null,
        to: filters.to ?? null,
        activityType: filters.activityType ?? null,
        eventId: filters.eventId ?? null,
      },
    },
  });

  const todayStr = todayInTimeZone(guard.org.timezone);
  const filename = `field-log-${guard.org.slug}-${todayStr}.csv`;

  return guard.applyCookies(
    new NextResponse(csv, {
      status: 200,
      headers: buildCsvDownloadHeaders(filename),
    }),
  );
}
