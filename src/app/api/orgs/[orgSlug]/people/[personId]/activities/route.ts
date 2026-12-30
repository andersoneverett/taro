import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
} from "@/lib/auth/guards";
import {
  formatOrgLocalDate,
  mapSupporterRpcError,
} from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  createSupporterActivitySchema,
  validateActivityFulfilledOnForOrgToday,
  validateActivityOccurredOnForOrgToday,
} from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid personId");

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(personId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid personId" },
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

  const parsed = createSupporterActivitySchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid activity input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (parsed.data.activity_type === "donation_pledge") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      return finGuard.response;
    }
  }

  const orgToday = formatOrgLocalDate(new Date(), guard.org.timezone);
  const dateCheck = validateActivityOccurredOnForOrgToday(
    parsed.data.status,
    parsed.data.occurred_on,
    orgToday,
  );
  if (!dateCheck.ok) {
    return guard.applyCookies(
      NextResponse.json(
        { error: dateCheck.message, code: "validation_error" },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const fulfilledCheck = validateActivityFulfilledOnForOrgToday(
    parsed.data.activity_type,
    parsed.data.status,
    parsed.data.fulfilled_on,
    orgToday,
  );
  if (!fulfilledCheck.ok) {
    return guard.applyCookies(
      NextResponse.json(
        { error: fulfilledCheck.message, code: "validation_error" },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: activity, error } = await admin.rpc(
    "create_supporter_activity",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_person_id: personId,
      p_activity_type: parsed.data.activity_type,
      p_status: parsed.data.status,
      p_occurred_on: parsed.data.occurred_on,
      p_title: parsed.data.title,
      p_notes: parsed.data.notes,
      p_amount_cents: parsed.data.amount_cents as unknown as number,
      p_visibility: parsed.data.visibility,
      p_fulfilled_on: parsed.data.fulfilled_on as unknown as string,
    },
  );

  if (error || !activity) {
    const mapped = mapSupporterRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  // M4: Persist per-activity planned due_at without overwriting people.next_follow_up_at.
  let savedActivity = activity as Record<string, unknown>;
  if (
    parsed.data.status === "planned" &&
    parsed.data.due_at &&
    typeof savedActivity.id === "string"
  ) {
    const dueIso = new Date(parsed.data.due_at).toISOString();
    const { data: withDue } = await admin
      .from("supporter_activities")
      .update({ due_at: dueIso })
      .eq("id", savedActivity.id)
      .eq("org_id", guard.org.id)
      .select("*")
      .maybeSingle();
    if (withDue) {
      savedActivity = withDue as Record<string, unknown>;
    }
  }

  return guard.applyCookies(
    NextResponse.json({ activity: savedActivity }, { status: 201, headers: NO_STORE }),
  );
}
