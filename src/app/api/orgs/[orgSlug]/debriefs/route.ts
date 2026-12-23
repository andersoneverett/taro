import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  createShiftDebriefSchema,
  mapCallingRpcError,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const listDebriefsQuerySchema = z.object({
  event_id: z.string().uuid("Invalid event_id").optional(),
  field_log_id: z.string().uuid("Invalid field_log_id").optional(),
  from: z.string().regex(ISO_DATE_RE, "from must be YYYY-MM-DD").optional(),
  to: z.string().regex(ISO_DATE_RE, "to must be YYYY-MM-DD").optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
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
  const parsed = listDebriefsQuerySchema.safeParse({
    event_id: sp.get("event_id") ?? undefined,
    field_log_id: sp.get("field_log_id") ?? undefined,
    from: sp.get("from") ?? undefined,
    to: sp.get("to") ?? undefined,
    limit: sp.get("limit") ?? undefined,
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

  const admin = createSupabaseAdminClient();
  let query = admin
    .from("shift_debriefs")
    .select(
      "id, org_id, author_user_id, field_log_id, event_id, shift_id, debrief_date, ward_precinct, turnout_vibe, issue_tags, issue_notes, turf_blockers, standout_volunteers, general_notes, created_at, updated_at",
    )
    .eq("org_id", guard.org.id)
    .order("debrief_date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(parsed.data.limit);

  if (parsed.data.event_id) {
    query = query.eq("event_id", parsed.data.event_id);
  }
  if (parsed.data.field_log_id) {
    query = query.eq("field_log_id", parsed.data.field_log_id);
  }
  if (parsed.data.from) {
    query = query.gte("debrief_date", parsed.data.from);
  }
  if (parsed.data.to) {
    query = query.lte("debrief_date", parsed.data.to);
  }

  const { data: debriefs, error } = await query;
  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load shift debriefs", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { debriefs: debriefs ?? [] },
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

  const parsed = createShiftDebriefSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid shift debrief input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const orgToday = formatOrgLocalDate(new Date(), guard.org.timezone);
  if (parsed.data.debrief_date > orgToday) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "debrief_date cannot be in the future",
          issues: [
            { field: "debrief_date", message: "Cannot be in the future" },
          ],
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: debrief, error } = await admin.rpc("create_shift_debrief", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_debrief_date: parsed.data.debrief_date,
    p_turnout_vibe: parsed.data.turnout_vibe,
    p_issue_tags: parsed.data.issue_tags,
    p_issue_notes: parsed.data.issue_notes,
    p_turf_blockers: parsed.data.turf_blockers,
    p_standout_volunteers: parsed.data.standout_volunteers,
    p_general_notes: parsed.data.general_notes,
    p_ward_precinct: parsed.data.ward_precinct ?? undefined,
    p_field_log_id: parsed.data.field_log_id ?? undefined,
    p_event_id: parsed.data.event_id ?? undefined,
    p_shift_id: parsed.data.shift_id ?? undefined,
  });

  if (error || !debrief) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ debrief }, { status: 201, headers: NO_STORE }),
  );
}
