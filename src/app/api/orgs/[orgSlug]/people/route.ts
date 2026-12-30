import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  mapSupporterRpcError,
  sanitizeStaffPersonRow,
} from "@/lib/crm/supporter-data";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createSupporterSchema,
  segmentFilterSpecSchema,
  supporterDirectoryQuerySchema,
} from "@/lib/validation/supporters";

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
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  const sp = request.nextUrl.searchParams;
  const rawTagIds = sp
    .getAll("tag_ids")
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);

  const parsed = supporterDirectoryQuerySchema.safeParse({
    search: sp.get("search"),
    type: sp.get("type") ?? undefined,
    lapsed_days: sp.get("lapsed_days") ?? undefined,
    page: sp.get("page") ?? undefined,
    page_size: sp.get("page_size") ?? undefined,
    segment_id: sp.get("segment_id") ?? undefined,
    include_dnc: sp.get("include_dnc") ?? undefined,
    sort_by: sp.get("sort_by") ?? undefined,
    tag_ids: rawTagIds.length > 0 ? rawTagIds : undefined,
    source_code: sp.get("source_code") ?? undefined,
    pipeline_stage: sp.get("pipeline_stage") ?? undefined,
    owner_person_id: sp.get("owner_person_id") ?? undefined,
    ward_precinct: sp.get("ward_precinct") ?? undefined,
    preferred_language: sp.get("preferred_language") ?? undefined,
    skill: sp.get("skill") ?? undefined,
    availability: sp.get("availability") ?? undefined,
    interest: sp.get("interest") ?? undefined,
    min_show_rate: sp.get("min_show_rate") ?? undefined,
    repeat_only: sp.get("repeat_only") ?? undefined,
    contactable_channel: sp.get("contactable_channel") ?? undefined,
    created_within_days: sp.get("created_within_days") ?? undefined,
    rsvp_status: sp.get("rsvp_status") ?? undefined,
    attended_min: sp.get("attended_min") ?? undefined,
    followup_due_within_days: sp.get("followup_due_within_days") ?? undefined,
    engagement_stage: sp.get("engagement_stage") ?? undefined,
  });

  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid supporter query params",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const q = parsed.data;
  const adHocFilterRaw: Record<string, unknown> = {};
  if (q.tag_ids !== undefined) adHocFilterRaw.tag_ids = q.tag_ids;
  if (q.source_code !== undefined) adHocFilterRaw.source_code = q.source_code;
  if (q.pipeline_stage !== undefined)
    adHocFilterRaw.pipeline_stage = q.pipeline_stage;
  if (q.owner_person_id !== undefined)
    adHocFilterRaw.owner_person_id = q.owner_person_id;
  if (q.ward_precinct !== undefined)
    adHocFilterRaw.ward_precinct = q.ward_precinct;
  if (q.preferred_language !== undefined)
    adHocFilterRaw.preferred_language = q.preferred_language;
  if (q.skill !== undefined) adHocFilterRaw.skill = q.skill;
  if (q.availability !== undefined) adHocFilterRaw.availability = q.availability;
  if (q.interest !== undefined) adHocFilterRaw.interest = q.interest;
  if (q.min_show_rate !== undefined)
    adHocFilterRaw.min_show_rate = q.min_show_rate;
  if (q.repeat_only !== undefined) adHocFilterRaw.repeat_only = q.repeat_only;
  if (q.contactable_channel !== undefined)
    adHocFilterRaw.contactable_channel = q.contactable_channel;
  if (q.created_within_days !== undefined)
    adHocFilterRaw.created_within_days = q.created_within_days;
  if (q.rsvp_status !== undefined) adHocFilterRaw.rsvp_status = q.rsvp_status;
  if (q.attended_min !== undefined) adHocFilterRaw.attended_min = q.attended_min;
  if (q.followup_due_within_days !== undefined)
    adHocFilterRaw.followup_due_within_days = q.followup_due_within_days;
  if (q.engagement_stage !== undefined)
    adHocFilterRaw.engagement_stage = q.engagement_stage;

  const filterParsed = segmentFilterSpecSchema.safeParse(adHocFilterRaw);
  if (!filterParsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: filterParsed.error.issues[0]?.message ?? "Invalid filter params",
          issues: filterParsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }
  const hasAdHocFilters = Object.keys(filterParsed.data).length > 0;

  const admin = createSupabaseAdminClient();
  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);
  const { auth: authed, org: activeOrg, applyCookies } = guard;

  const financialDeniedResponse = (): NextResponse => {
    const membership = authed.memberships.find(
      (m) => m.org.id === activeOrg.id,
    );
    if (
      membership?.role === "organizer" &&
      membership.canCallTime &&
      authed.aal !== "aal2"
    ) {
      return applyCookies(
        NextResponse.json(
          {
            error:
              "Multi-factor authentication (TOTP) is required for financial records",
            code: "mfa_required",
          },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return applyCookies(
      NextResponse.json(
        {
          error: "Call Time / donor access is required for financial records",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  };

  // Distinguish mfa_required (call_time organizer at aal1) from forbidden.
  if (
    (q.type === "donation_pledge" ||
      filterParsed.data.activity_type === "donation_pledge") &&
    !canFinancial
  ) {
    return financialDeniedResponse();
  }

  // Scope segment_id strictly by org_id = guard.org.id for financial pre-check.
  if (q.segment_id !== undefined) {
    const { data: segmentRow } = await admin
      .from("saved_segments")
      .select("id, requires_financial_access")
      .eq("id", q.segment_id)
      .eq("org_id", guard.org.id)
      .maybeSingle();

    if (!segmentRow) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Saved segment not found", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (segmentRow.requires_financial_access && !canFinancial) {
      return financialDeniedResponse();
    }
  }

  const actorAal = guard.auth.aal ?? "aal1";

  const [summaryRes, listRes] = await Promise.all([
    admin.rpc("get_org_supporter_summary", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: actorAal,
      p_lapsed_days: q.lapsed_days,
    }),
    admin.rpc("list_org_supporters", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: actorAal,
      p_search: q.search ?? undefined,
      p_type: q.type,
      p_lapsed_days: q.lapsed_days,
      p_page: q.page,
      p_page_size: q.page_size,
      ...(hasAdHocFilters ? { p_filter_spec: filterParsed.data } : {}),
      ...(q.segment_id !== undefined ? { p_segment_id: q.segment_id } : {}),
      p_include_dnc: q.include_dnc,
      p_sort_by: q.sort_by,
    }),
  ]);

  if (summaryRes.error) {
    const mapped = mapSupporterRpcError(summaryRes.error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }
  if (listRes.error) {
    const mapped = mapSupporterRpcError(listRes.error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const summary = summaryRes.data?.[0] ?? {
    total_supporters: 0,
    volunteers: 0,
    attended_volunteers: 0,
    yard_sign_hosts: 0,
    house_party_hosts: 0,
    endorsements: 0,
    pledged_donors: canFinancial ? 0 : null,
    fulfilled_donors: canFinancial ? 0 : null,
    pledged_total_cents: canFinancial ? 0 : null,
    fulfilled_total_cents: canFinancial ? 0 : null,
    portal_activated: 0,
    lapsed_count: 0,
    lapsed_days: q.lapsed_days,
  };

  const rows = listRes.data ?? [];
  const totalCount = Number(rows[0]?.total_count ?? 0);
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / q.page_size);

  const people = rows.map(({ total_count: _tc, ...rest }) => {
    void _tc;
    return rest;
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        summary,
        people,
        pagination: {
          page: q.page,
          page_size: q.page_size,
          total_count: totalCount,
          total_pages: totalPages,
        },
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

  const parsed = createSupporterSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid supporter input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const personId = randomUUID();
  const unsub = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
    rowId: personId,
    secrets: env.tokenSecrets,
  });

  const admin = createSupabaseAdminClient();
  const { data: created, error } = await admin.rpc("create_supporter_person", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_first_name: parsed.data.first_name,
    p_last_name: parsed.data.last_name,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone as unknown as string,
    p_notes: parsed.data.notes,
    p_unsub_hash: unsub.tokenHash,
    p_unsub_key_ver: unsub.keyVersion,
    ...(parsed.data.source_code !== undefined
      ? { p_source_code: parsed.data.source_code as unknown as string }
      : {}),
    ...(parsed.data.utm_source !== undefined
      ? { p_utm_source: parsed.data.utm_source as unknown as string }
      : {}),
    ...(parsed.data.utm_medium !== undefined
      ? { p_utm_medium: parsed.data.utm_medium as unknown as string }
      : {}),
    ...(parsed.data.utm_campaign !== undefined
      ? { p_utm_campaign: parsed.data.utm_campaign as unknown as string }
      : {}),
    ...(parsed.data.referrer_person_id !== undefined
      ? {
          p_referrer_person_id: parsed.data
            .referrer_person_id as unknown as string,
        }
      : {}),
    ...(parsed.data.ward_precinct !== undefined
      ? { p_ward_precinct: parsed.data.ward_precinct as unknown as string }
      : {}),
    ...(parsed.data.preferred_language !== undefined
      ? {
          p_preferred_language: parsed.data
            .preferred_language as unknown as string,
        }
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
    ...(parsed.data.owner_person_id !== undefined
      ? { p_owner_person_id: parsed.data.owner_person_id as unknown as string }
      : {}),
    ...(parsed.data.next_action_at !== undefined
      ? { p_next_action_at: parsed.data.next_action_at as unknown as string }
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
    ...(parsed.data.preferred_contact_method !== undefined
      ? {
          p_preferred_contact_method: parsed.data
            .preferred_contact_method as unknown as string,
        }
      : {}),
  });

  if (error || !created) {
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
      { person: sanitizeStaffPersonRow(created) },
      { status: 201, headers: NO_STORE },
    ),
  );
}
