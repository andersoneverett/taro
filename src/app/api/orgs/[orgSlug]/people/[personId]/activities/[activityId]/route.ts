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
  type SupporterActivityType,
  updateSupporterActivitySchema,
  validateActivityFulfilledOnForOrgToday,
  validateActivityOccurredOnForOrgToday,
} from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string; activityId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid identifier");

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId, activityId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (
    !uuidSchema.safeParse(personId).success ||
    !uuidSchema.safeParse(activityId).success
  ) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid personId or activityId" },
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

  const parsed = updateSupporterActivitySchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid activity update",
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
  const { data: stored, error: storedErr } = await admin
    .from("supporter_activities")
    .select("id, activity_type")
    .eq("id", activityId)
    .eq("org_id", guard.org.id)
    .eq("person_id", personId)
    .maybeSingle();

  if (storedErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load activity" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!stored) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Activity not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  // Enforce financial authorization against BOTH stored and requested activity_type.
  if (
    stored.activity_type === "donation_pledge" ||
    parsed.data.activity_type === "donation_pledge"
  ) {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      return finGuard.response;
    }
  }

  if (
    parsed.data.activity_type !== undefined &&
    parsed.data.activity_type !== stored.activity_type
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "activity_type cannot be changed after creation",
          code: "validation_error",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (
    stored.activity_type === "donation_pledge" &&
    parsed.data.amount_cents === null
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Donation pledges require an amount",
          code: "validation_error",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }
  if (
    stored.activity_type !== "donation_pledge" &&
    parsed.data.amount_cents !== null
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Only donation pledges may include an amount",
          code: "validation_error",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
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
    stored.activity_type as SupporterActivityType,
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

  const { data: updated, error } = await admin.rpc(
    "update_supporter_activity",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_activity_id: activityId,
      p_person_id: personId,
      p_status: parsed.data.status,
      p_occurred_on: parsed.data.occurred_on,
      p_title: parsed.data.title,
      p_notes: parsed.data.notes,
      p_amount_cents: parsed.data.amount_cents as unknown as number,
      p_visibility: parsed.data.visibility,
      p_activity_type: parsed.data.activity_type ?? undefined,
      p_fulfilled_on: parsed.data.fulfilled_on as unknown as string,
    },
  );

  if (error || !updated) {
    const mapped = mapSupporterRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ activity: updated }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId, activityId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (
    !uuidSchema.safeParse(personId).success ||
    !uuidSchema.safeParse(activityId).success
  ) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid personId or activityId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: stored, error: storedErr } = await admin
    .from("supporter_activities")
    .select("id, activity_type")
    .eq("id", activityId)
    .eq("org_id", guard.org.id)
    .eq("person_id", personId)
    .maybeSingle();

  if (storedErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load activity" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!stored) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Activity not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (stored.activity_type === "donation_pledge") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      return finGuard.response;
    }
  }

  const { error } = await admin.rpc("delete_supporter_activity", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_activity_id: activityId,
    p_person_id: personId,
  });

  if (error) {
    const mapped = mapSupporterRpcError(error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { ok: true, deleted_activity_id: activityId },
      { status: 200, headers: NO_STORE },
    ),
  );
}
