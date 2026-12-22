import { NextResponse, type NextRequest } from "next/server";
import {
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  fieldLogCreateSchema,
  fieldLogListQuerySchema,
} from "@/lib/validation/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const sp = request.nextUrl.searchParams;
  const parsed = fieldLogListQuerySchema.safeParse({
    limit: sp.get("limit") ?? undefined,
    offset: sp.get("offset") ?? undefined,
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
            parsed.error.issues[0]?.message ?? "Invalid field log query params",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const q = parsed.data;
  const admin = createSupabaseAdminClient();

  let query = admin
    .from("field_log")
    .select(
      "id, org_id, logged_by, event_id, shift_id, activity_date, activity_type, volunteers_attended, attempts, contacts, support_ids, notes, idempotency_key, created_at, updated_at",
      { count: "exact" },
    )
    .eq("org_id", guard.org.id)
    .order("activity_date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(q.offset, q.offset + q.limit - 1);

  if (q.from) {
    query = query.gte("activity_date", q.from);
  }
  if (q.to) {
    query = query.lte("activity_date", q.to);
  }
  if (q.activityType) {
    query = query.eq("activity_type", q.activityType);
  }
  if (q.eventId) {
    query = query.eq("event_id", q.eventId);
  }

  const { data: rows, count, error } = await query;
  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        { error: error.message },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const eventIds = [
    ...new Set((rows ?? []).map((r) => r.event_id).filter((id): id is string => Boolean(id))),
  ];
  const shiftIds = [
    ...new Set((rows ?? []).map((r) => r.shift_id).filter((id): id is string => Boolean(id))),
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

  const entries = (rows ?? []).map((row) => ({
    ...row,
    event_title: row.event_id ? (eventTitleMap.get(row.event_id) ?? null) : null,
    shift_starts_at: row.shift_id ? (shiftStartMap.get(row.shift_id) ?? null) : null,
  }));

  return guard.applyCookies(
    NextResponse.json(
      {
        entries,
        total: count ?? entries.length,
        limit: q.limit,
        offset: q.offset,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  // Intentionally requireActiveOrg: false so matching idempotency replays succeed on suspended orgs.
  // create_field_log_entry enforces active org strictly on fresh inserts inside SQL.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = fieldLogCreateSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid field log entry",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  const { data: result, error: rpcError } = await admin.rpc(
    "create_field_log_entry",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_activity_date: d.activityDate,
      p_activity_type: d.activityType,
      p_volunteers_attended: d.volunteersAttended,
      p_attempts: d.attempts,
      p_contacts: d.contacts,
      p_support_ids: d.supportIds,
      p_notes: d.notes,
      p_event_id: d.eventId as string,
      p_shift_id: d.shiftId as string,
      p_idempotency_key: d.idempotencyKey,
    },
  );

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : rpcError.code === "23503" ||
                rpcError.code === "23514" ||
                rpcError.code === "22023" ||
                rpcError.message.includes("future_activity_date:")
              ? 422
              : 400;
    const code = rpcError.message.includes("org_suspended:")
      ? "org_suspended"
      : rpcError.code === "23503"
        ? "invalid_event_or_shift"
        : rpcError.message.includes("future_activity_date:")
          ? "future_activity_date"
          : undefined;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message, ...(code ? { code } : {}) },
        { status, headers: NO_STORE },
      ),
    );
  }

  const payload = result as unknown as {
    status: "created" | "duplicate" | "conflict";
    entry: Record<string, unknown>;
  };

  if (payload.status === "duplicate") {
    return guard.applyCookies(
      NextResponse.json(
        { duplicate: true, entry: payload.entry },
        { status: 200, headers: NO_STORE },
      ),
    );
  }

  if (payload.status === "conflict") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "This submission was already saved with different values. You can update the saved entry or save as a new entry.",
          code: "idempotency_conflict",
          existing_entry: payload.entry,
        },
        { status: 409, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { entry: payload.entry },
      { status: 201, headers: NO_STORE },
    ),
  );
}
