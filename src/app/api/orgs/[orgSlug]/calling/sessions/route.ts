import { NextResponse, type NextRequest } from "next/server";
import {
  canAccessOrgFinancials,
  requireOrgFinancialAccess,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  createCallSessionSchema,
  listCallSessionsQuerySchema,
  mapCallingRpcError,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

interface QueueCountBucket {
  pending: number;
  leased: number;
  completed: number;
  skipped: number;
  dnc_suppressed: number;
  total: number;
}

function emptyQueueBucket(): QueueCountBucket {
  return {
    pending: 0,
    leased: 0,
    completed: 0,
    skipped: 0,
    dnc_suppressed: 0,
    total: 0,
  };
}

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
    return withNoStore(guard.response);
  }

  const sp = request.nextUrl.searchParams;
  const parsed = listCallSessionsQuerySchema.safeParse({
    session_type: sp.get("session_type") ?? undefined,
    status: sp.get("status") ?? undefined,
  });
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid query parameters",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const { session_type: sessionType, status } = parsed.data;
  if (sessionType === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: false,
      allowPlatformAdmin: true,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);
  const admin = createSupabaseAdminClient();

  let query = admin
    .from("call_sessions")
    .select(
      "id, org_id, session_type, title, script_id, source_segment_id, target_event_id, status, max_attempts, created_by, created_at, updated_at, closed_at",
    )
    .eq("org_id", guard.org.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (sessionType) {
    query = query.eq("session_type", sessionType);
  } else if (!canFinancial) {
    query = query.neq("session_type", "call_time");
  }

  if (status && status !== "all") {
    query = query.eq("status", status);
  }

  const { data: sessionRows, error: sessionsErr } = await query;
  if (sessionsErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call sessions", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const sessions = sessionRows ?? [];
  const countsBySession = new Map<string, QueueCountBucket>();

  if (sessions.length > 0) {
    const { data: queueRows, error: qErr } = await admin
      .from("call_queue_items")
      .select("session_id, status")
      .eq("org_id", guard.org.id)
      .in(
        "session_id",
        sessions.map((s) => s.id),
      );

    if (qErr) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Failed to load queue progress", code: "internal_error" },
          { status: 500, headers: NO_STORE },
        ),
      );
    }

    for (const row of queueRows ?? []) {
      const bucket = countsBySession.get(row.session_id) ?? emptyQueueBucket();
      bucket.total += 1;
      switch (row.status) {
        case "pending":
          bucket.pending += 1;
          break;
        case "leased":
          bucket.leased += 1;
          break;
        case "completed":
          bucket.completed += 1;
          break;
        case "skipped":
          bucket.skipped += 1;
          break;
        case "dnc_suppressed":
          bucket.dnc_suppressed += 1;
          break;
      }
      countsBySession.set(row.session_id, bucket);
    }
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        sessions: sessions.map((s) => ({
          ...s,
          queue: countsBySession.get(s.id) ?? emptyQueueBucket(),
        })),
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
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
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

  const parsed = createCallSessionSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid session input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (parsed.data.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const admin = createSupabaseAdminClient();
  const { data: sessionResult, error } = await admin.rpc("create_call_session", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_session_type: parsed.data.session_type,
    p_title: parsed.data.title,
    p_script_id: parsed.data.script_id ?? undefined,
    p_source_segment_id: parsed.data.source_segment_id ?? undefined,
    p_target_event_id: parsed.data.target_event_id ?? undefined,
    p_max_attempts: parsed.data.max_attempts,
    p_client_request_id: parsed.data.client_request_id ?? undefined,
    p_enqueue_on_create: parsed.data.enqueue_on_create,
    p_max_queue_size: parsed.data.max_queue_size,
    p_person_ids: parsed.data.person_ids ?? undefined,
  });

  if (error || !sessionResult) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const sessionObj = sessionResult as Record<string, unknown>;
  return guard.applyCookies(
    NextResponse.json(
      {
        session: sessionObj,
        enqueued_count:
          typeof sessionObj.enqueued_count === "number"
            ? sessionObj.enqueued_count
            : 0,
        skip_reasons:
          sessionObj.skip_reasons && typeof sessionObj.skip_reasons === "object"
            ? sessionObj.skip_reasons
            : null,
      },
      { status: 201, headers: NO_STORE },
    ),
  );
}
