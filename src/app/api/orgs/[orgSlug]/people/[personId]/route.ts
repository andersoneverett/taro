import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
  writeAuditLog,
} from "@/lib/auth/guards";
import {
  buildOrgReferralUrl,
  computeSupporterEngagement,
  computeSupporterReliability,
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
      "id, org_id, first_name, last_name, email, phone, notes, reminders_opt_out, sms_consent, source_code, utm_source, utm_medium, utm_campaign, referrer_person_id, referral_code, ward_precinct, preferred_language, skills, availability, interests, owner_person_id, next_action_at, next_follow_up_at, next_follow_up_note, pipeline_stage, do_not_call, do_not_call_at, do_not_contact, do_not_contact_at, bad_email, bad_phone, preferred_contact_method, created_at, updated_at",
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
      "id, org_id, person_id, activity_type, status, occurred_on, fulfilled_on, title, notes, amount_cents, visibility, created_by, created_by_person_id, created_at, updated_at",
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

  let externalIdsQuery = admin
    .from("person_external_ids")
    .select("id, system, external_id, created_at, updated_at")
    .eq("org_id", guard.org.id)
    .eq("person_id", personId)
    .order("system", { ascending: true });

  if (!canFinancial) {
    externalIdsQuery = externalIdsQuery.in("system", [
      "van",
      "action_network",
    ]);
  }

  const [
    portalRes,
    tagsRes,
    externalIdsRes,
    suppressionRes,
    ownerRes,
    referrerRes,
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
    admin
      .from("person_tags")
      .select("supporter_tags!inner(id, name, slug, color)")
      .eq("org_id", guard.org.id)
      .eq("person_id", personId),
    externalIdsQuery,
    admin
      .from("email_suppressions")
      .select("email")
      .eq("email", person.email.toLowerCase())
      .maybeSingle(),
    person.owner_person_id
      ? admin
          .from("people")
          .select("id, first_name, last_name")
          .eq("id", person.owner_person_id)
          .eq("org_id", guard.org.id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    person.referrer_person_id
      ? admin
          .from("people")
          .select("id, first_name, last_name")
          .eq("id", person.referrer_person_id)
          .eq("org_id", guard.org.id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    // Full-history engagement & reliability queries (never truncated by the 50-row slice).
    admin
      .from("rsvps")
      .select("shift_id, status, shifts!inner(status, starts_at)")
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
    tagsRes.error ||
    externalIdsRes.error ||
    suppressionRes.error ||
    ownerRes.error ||
    referrerRes.error ||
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

  const normalizedRsvpsForMetrics = (allRsvpsEngRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    return {
      shiftId: row.shift_id,
      status: row.status,
      shiftStatus: shift.status,
      shiftStartsAt: shift.starts_at,
    };
  });

  const orgToday = formatOrgLocalDate(new Date(), guard.org.timezone);
  const engagement = computeSupporterEngagement({
    createdAt: person.created_at,
    orgTimezone: guard.org.timezone,
    orgToday,
    lapsedDays,
    doNotContact: person.do_not_contact,
    rsvps: normalizedRsvpsForMetrics,
    activities: (allActivitiesEngRes.data ?? []).map((row) => ({
      activityType: row.activity_type,
      status: row.status,
      occurredOn: row.occurred_on,
    })),
  });

  const reliability = computeSupporterReliability({
    orgTimezone: guard.org.timezone,
    rsvps: normalizedRsvpsForMetrics,
  });

  const isEmailSuppressed = Boolean(suppressionRes.data);
  const contactability = {
    do_not_call: person.do_not_call,
    do_not_call_at: person.do_not_call_at,
    do_not_contact: person.do_not_contact,
    do_not_contact_at: person.do_not_contact_at,
    bad_email: person.bad_email,
    bad_phone: person.bad_phone,
    preferred_contact_method: person.preferred_contact_method,
    reminders_opt_out: person.reminders_opt_out,
    is_email_suppressed: isEmailSuppressed,
    is_contactable_email:
      !person.do_not_contact &&
      !person.bad_email &&
      !person.reminders_opt_out &&
      !isEmailSuppressed,
    is_contactable_phone:
      !person.do_not_contact &&
      !person.do_not_call &&
      !person.bad_phone &&
      Boolean(person.phone && person.phone.trim() !== ""),
  };

  const tags = (tagsRes.data ?? []).map((row) => {
    const tag = Array.isArray(row.supporter_tags)
      ? row.supporter_tags[0]!
      : row.supporter_tags;
    return tag;
  });

  const [refPeopleRes, refRsvpsRes] = await Promise.all([
    admin
      .from("people")
      .select("id")
      .eq("org_id", guard.org.id)
      .eq("referrer_person_id", personId)
      .neq("id", personId),
    admin
      .from("rsvps")
      .select("person_id")
      .eq("org_id", guard.org.id)
      .eq("referrer_person_id", personId)
      .neq("person_id", personId),
  ]);
  const recruitedSet = new Set<string>();
  for (const r of refPeopleRes.data ?? []) recruitedSet.add(r.id);
  for (const r of refRsvpsRes.data ?? []) recruitedSet.add(r.person_id);

  const isPlatformAdminViewer =
    guard.auth.isPlatformAdmin &&
    !guard.auth.memberships.some((m) => m.org.id === guard.org.id);

  const rsvpsTotal = rsvpsPageRes.count ?? 0;
  const activitiesTotal = activitiesPageRes.count ?? 0;

  return guard.applyCookies(
    NextResponse.json(
      {
        person: {
          ...sanitizeStaffPersonRow(person),
          next_follow_up_at: person.next_follow_up_at,
          next_follow_up_note: isPlatformAdminViewer
            ? null
            : person.next_follow_up_note,
        },
        portal_activated: Boolean(portalRes.data),
        referral_url: person.referral_code
          ? buildOrgReferralUrl(guard.org.slug, person.referral_code)
          : null,
        referred_by: referrerRes.data ?? null,
        recruited_count: recruitedSet.size,
        tags,
        external_ids: externalIdsRes.data ?? [],
        owner: ownerRes.data ?? null,
        referrer: referrerRes.data ?? null,
        reliability,
        contactability,
        engagement,
        permissions: {
          can_access_financials: canFinancial,
          needs_financial_mfa_step_up: needsFinancialMfaStepUp,
          can_delete: guard.role === "admin",
          can_clear_dnc: guard.role === "admin",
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
    ...(parsed.data.ward_precinct === null
      ? { p_clear_ward_precinct: true }
      : parsed.data.ward_precinct !== undefined
        ? { p_ward_precinct: parsed.data.ward_precinct }
        : {}),
    ...(parsed.data.preferred_language === null
      ? { p_clear_preferred_language: true }
      : parsed.data.preferred_language !== undefined
        ? { p_preferred_language: parsed.data.preferred_language }
        : {}),
    ...(parsed.data.skills !== undefined
      ? { p_skills: parsed.data.skills }
      : {}),
    ...(parsed.data.availability !== undefined
      ? { p_availability: parsed.data.availability }
      : {}),
    ...(parsed.data.interests !== undefined
      ? { p_interests: parsed.data.interests }
      : {}),
    ...(parsed.data.owner_person_id === null
      ? { p_clear_owner: true }
      : parsed.data.owner_person_id !== undefined
        ? { p_owner_person_id: parsed.data.owner_person_id }
        : {}),
    ...(parsed.data.next_action_at === null
      ? { p_clear_next_action: true }
      : parsed.data.next_action_at !== undefined
        ? { p_next_action_at: parsed.data.next_action_at }
        : {}),
    ...(parsed.data.pipeline_stage !== undefined
      ? { p_pipeline_stage: parsed.data.pipeline_stage }
      : {}),
    ...(parsed.data.do_not_call !== undefined
      ? { p_do_not_call: parsed.data.do_not_call }
      : {}),
    ...(parsed.data.do_not_contact !== undefined
      ? { p_do_not_contact: parsed.data.do_not_contact }
      : {}),
    ...(parsed.data.bad_email !== undefined
      ? { p_bad_email: parsed.data.bad_email }
      : {}),
    ...(parsed.data.bad_phone !== undefined
      ? { p_bad_phone: parsed.data.bad_phone }
      : {}),
    ...(parsed.data.preferred_contact_method === null
      ? { p_clear_preferred_contact_method: true }
      : parsed.data.preferred_contact_method !== undefined
        ? { p_preferred_contact_method: parsed.data.preferred_contact_method }
        : {}),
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
