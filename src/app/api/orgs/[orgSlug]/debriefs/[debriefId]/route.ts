import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  mapCallingRpcError,
  updateShiftDebriefSchema,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; debriefId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid debriefId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, debriefId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(debriefId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid debriefId" },
        { status: 400, headers: NO_STORE },
      ),
    );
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

  const parsed = updateShiftDebriefSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid shift debrief update",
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
  const { data: debrief, error } = await admin.rpc("update_shift_debrief", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_debrief_id: debriefId,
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
    NextResponse.json({ debrief }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, debriefId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(debriefId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid debriefId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { error } = await admin.rpc("delete_shift_debrief", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_debrief_id: debriefId,
  });

  if (error) {
    const mapped = mapCallingRpcError(error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE }),
  );
}
