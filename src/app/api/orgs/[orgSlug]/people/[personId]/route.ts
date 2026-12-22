import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
  writeAuditLog,
} from "@/lib/auth/guards";
import {
  computeSupporterEngagement,
  formatOrgLocalDate,
  mapSupporterRpcError,
  sanitizeStaffPersonRow,
} from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateSupporterSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const PAGE_LIMIT = 50;

const uuidSchema = z.string().uuid("Invalid personId");

const profileQuerySchema = z.object({
  rsvps_offset: z.coerce.number().int().min(0).optional().default(0),
  activities_offset: z.coerce.number().int().min(0).optional().default(0),
  lapsed_days: z.coerce.number().int().min(7).max(365).optional().default(30),
});

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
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

  const sp = request.nextUrl.searchParams;
  const queryParsed = profileQuerySchema.safeParse({
    rsvps_offset: sp.get("rsvps_offset") ?? undefined,
    activities_offset: sp.get("activities_offset") ?? undefined,
    lapsed_days: sp.get("lapsed_days") ?? undefined,
  });
  if (!queryParsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            queryParsed.error.issues[0]?.message ?? "Invalid profile query params",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const { rsvps_offset: rsvpsOffset, activities_offset: activitiesOffset, lapsed_days: lapsedDays } =
    queryParsed.data;

  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);
  const membership = guard.auth.memberships.find(
    (m) => m.org.id === guard.org.id,
  );
  const needsFinancialMfaStepUp = Boolean(
    membership?.role === "organizer" &&
      membership.canCallTime &&
      guard.auth.aal !== "aal2",
  );

  const admin = createSupabaseAdminClient();
  const { data: person, error: personErr } = await admin
    .from("people")
    .select(
      "id, org_id, first_name, last_name, email, phone, notes, reminders_opt_out, sms_consent, created_at, updated_at",
    )
    .eq("id", personId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (personErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load supporter profile" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!person) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Person not found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  let activitiesPageQuery = admin
    .from("supporter_activities")
    .select(
      "id, org_id, person_id, activity_type, status, occurred_on, title, notes, amount_cents, visibility, created_by, created_by_person_id, created_at, updated_at",
      { count: "exact" },
    )
    .eq("org_id", guard.org.id)
    .eq("person_id", personId);

  if (!canFinancial) {
    activitiesPageQuery = activitiesPageQuery.neq(
      "activity_type",
      "donation_pledge",
    );
  }

  const [
    portalRes,
    allRsvpsEngRes,
    allActivitiesEngRes,
    rsvpsPageRes,
    activitiesPageRes,
  ] = await Promise.all([
    admin
      .from("person_accounts")
      .select("id")
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .maybeSingle(),
    // Full-history engagement queries (never truncated by the 50-row slice).
    admin
      .from("rsvps")
      .select("status, shifts!inner(status, starts_at)")
      .eq("org_id", guard.org.id)
      .eq("person_id", personId),
    admin
      .from("supporter_activities")
      .select("activity_type, status, occurred_on")
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .neq("activity_type", "donation_pledge"),
    admin
      .from("rsvps")
      .select(
        "id, status, shift_id, event_id, created_at, updated_at, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
        { count: "exact" },
      )
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(rsvpsOffset, rsvpsOffset + PAGE_LIMIT - 1),
    activitiesPageQuery
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(activitiesOffset, activitiesOffset + PAGE_LIMIT - 1),
  ]);

  if (
    portalRes.error ||
    allRsvpsEngRes.error ||
    allActivitiesEngRes.error ||
    rsvpsPageRes.error ||
    activitiesPageRes.error
  ) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load supporter history" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const orgToday = formatOrgLocalDate(new Date(), guard.org.timezone);
  const engagement = computeSupporterEngagement({
    createdAt: person.created_at,
    orgTimezone: guard.org.timezone,
    orgToday,
    lapsedDays,
    rsvps: (allRsvpsEngRes.data ?? []).map((row) => {
      const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
      return {
        status: row.status,
        shiftStatus: shift.status,
        shiftStartsAt: shift.starts_at,
      };
    }),
    activities: (allActivitiesEngRes.data ?? []).map((row) => ({
      activityType: row.activity_type,
      status: row.status,
      occurredOn: row.occurred_on,
    })),
  });

  const rsvpsTotal = rsvpsPageRes.count ?? 0;
  const activitiesTotal = activitiesPageRes.count ?? 0;

  return guard.applyCookies(
    NextResponse.json(
      {
        person: sanitizeStaffPersonRow(person),
        portal_activated: Boolean(portalRes.data),
        engagement,
        permissions: {
          can_access_financials: canFinancial,
          needs_financial_mfa_step_up: needsFinancialMfaStepUp,
          can_delete: guard.role === "admin",
        },
        rsvps: (rsvpsPageRes.data ?? []).map((row) => {
          const shiftRaw = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
          const event = Array.isArray(shiftRaw.events)
            ? shiftRaw.events[0]!
            : shiftRaw.events;
          return {
            id: row.id,
            status: row.status,
            shift_id: row.shift_id,
            event_id: row.event_id,
            created_at: row.created_at,
            updated_at: row.updated_at,
            shift: {
              id: shiftRaw.id,
              starts_at: shiftRaw.starts_at,
              ends_at: shiftRaw.ends_at,
              status: shiftRaw.status,
            },
            event,
          };
        }),
        rsvps_pagination: {
          offset: rsvpsOffset,
          limit: PAGE_LIMIT,
          total_count: rsvpsTotal,
          has_more: rsvpsOffset + PAGE_LIMIT < rsvpsTotal,
        },
        activities: activitiesPageRes.data ?? [],
        activities_pagination: {
          offset: activitiesOffset,
          limit: PAGE_LIMIT,
          total_count: activitiesTotal,
          has_more: activitiesOffset + PAGE_LIMIT < activitiesTotal,
        },
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function PATCH(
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

  const parsed = updateSupporterSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid supporter update",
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
  const { data: updated, error } = await admin.rpc("update_supporter_person", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_first_name: parsed.data.first_name,
    p_last_name: parsed.data.last_name,
    p_phone: parsed.data.phone as unknown as string,
    p_notes: parsed.data.notes,
  });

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
    NextResponse.json(
      { person: sanitizeStaffPersonRow(updated) },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  // Admin (aal2) ONLY; blocked when org is suspended.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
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

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("people")
    .select("id")
    .eq("id", personId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Person not found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  const { count: rsvpCount } = await admin
    .from("rsvps")
    .select("id", { count: "exact", head: true })
    .eq("org_id", guard.org.id)
    .eq("person_id", personId);

  const { error } = await admin
    .from("people")
    .delete()
    .eq("id", personId)
    .eq("org_id", guard.org.id);

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        { error: error.message },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "person.deleted",
    targetType: "person",
    targetId: personId,
    metadata: {
      rsvp_count: rsvpCount ?? 0,
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      { ok: true, deleted_person_id: personId },
      { status: 200, headers: NO_STORE },
    ),
  );
}
