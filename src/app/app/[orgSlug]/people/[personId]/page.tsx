import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Supporter Profile",
};
import { z } from "zod";
import {
  SupporterProfileClient,
  type ProfileActivityItem,
  type ProfileCallHistoryItem,
  type ProfileContactability,
  type ProfileExternalIdItem,
  type ProfileRsvpItem,
  type ProfileTagItem,
} from "@/components/supporter-profile-client";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import {
  buildOrgReferralUrl,
  computeSupporterEngagement,
  computeSupporterReliability,
  formatOrgLocalDate,
  loadOrgStaffOwners,
  sanitizeStaffPersonRow,
} from "@/lib/crm/supporter-data";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface SupporterProfilePageProps {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const uuidSchema = z.string().uuid();
const PAGE_LIMIT = 50;

export default async function SupporterProfilePage({
  params,
}: SupporterProfilePageProps) {
  const { orgSlug, personId } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(
      `/login?next=${encodeURIComponent(`/app/${orgSlug}/people/${personId}`)}`,
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, timezone, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some(
    (pa) => pa.org.id === org.id,
  );
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/people/${personId}`));
  }

  if (!uuidSchema.safeParse(personId).success) {
    notFound();
  }

  const { data: person } = await admin
    .from("people")
    .select(
      "id, org_id, first_name, last_name, email, phone, notes, reminders_opt_out, sms_consent, source_code, utm_source, utm_medium, utm_campaign, referrer_person_id, referral_code, ward_precinct, preferred_language, skills, availability, interests, owner_person_id, next_action_at, next_follow_up_at, next_follow_up_note, pipeline_stage, do_not_call, do_not_call_at, do_not_contact, do_not_contact_at, bad_email, bad_phone, preferred_contact_method, created_at, updated_at",
    )
    .eq("id", personId)
    .eq("org_id", org.id)
    .maybeSingle();

  if (!person) {
    notFound();
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canWrite =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";
  const canDelete = effectiveRole === "admin" && org.status === "active";
  const canClearDnc = effectiveRole === "admin" && org.status === "active";
  const canAccessFinancials = canAccessOrgFinancials(auth, org.id);
  const needsFinancialMfaStepUp = Boolean(
    membership?.role === "organizer" &&
      membership.canCallTime &&
      auth.aal !== "aal2",
  );
  const mfaStepUpHref = mfaRedirectPath(
    auth,
    `/app/${org.slug}/people/${personId}`,
  );

  let activitiesPageQuery = admin
    .from("supporter_activities")
    .select(
      "id, org_id, person_id, activity_type, status, occurred_on, fulfilled_on, title, notes, amount_cents, visibility, created_by, created_by_person_id, created_at, updated_at",
      { count: "exact" },
    )
    .eq("org_id", org.id)
    .eq("person_id", personId);

  if (!canAccessFinancials) {
    activitiesPageQuery = activitiesPageQuery.neq(
      "activity_type",
      "donation_pledge",
    );
  }

  let externalIdsQuery = admin
    .from("person_external_ids")
    .select("id, system, external_id, created_at, updated_at")
    .eq("org_id", org.id)
    .eq("person_id", personId)
    .order("system", { ascending: true });

  if (!canAccessFinancials) {
    externalIdsQuery = externalIdsQuery.in("system", [
      "van",
      "action_network",
    ]);
  }

  let callHistoryQuery = admin
    .from("call_results")
    .select(
      "id, session_id, session_type, disposition, notes, callback_at, pledge_amount_cents, rsvp_shift_id, created_at, call_sessions!inner(title)",
    )
    .eq("org_id", org.id)
    .eq("person_id", personId)
    .order("created_at", { ascending: false })
    .limit(25);

  if (!canAccessFinancials) {
    callHistoryQuery = callHistoryQuery.neq("session_type", "call_time");
  }

  const [
    portalRes,
    personTagsRes,
    orgTagsRes,
    externalIdsRes,
    suppressionRes,
    referrerRes,
    staffOwners,
    allRsvpsEngRes,
    allActivitiesEngRes,
    rsvpsPageRes,
    activitiesPageRes,
    callHistoryRes,
    recruitedPeopleRes,
    recruitedRsvpsRes,
  ] = await Promise.all([
    admin
      .from("person_accounts")
      .select("id")
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .maybeSingle(),
    admin
      .from("person_tags")
      .select("supporter_tags!inner(id, name, slug, color)")
      .eq("org_id", org.id)
      .eq("person_id", personId),
    admin
      .from("supporter_tags")
      .select("id, name, slug, color")
      .eq("org_id", org.id)
      .order("name", { ascending: true }),
    externalIdsQuery,
    admin
      .from("email_suppressions")
      .select("email")
      .eq("email", person.email.toLowerCase())
      .maybeSingle(),
    person.referrer_person_id
      ? admin
          .from("people")
          .select("id, first_name, last_name")
          .eq("id", person.referrer_person_id)
          .eq("org_id", org.id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    loadOrgStaffOwners(org.id),
    admin
      .from("rsvps")
      .select("shift_id, status, shifts!inner(status, starts_at)")
      .eq("org_id", org.id)
      .eq("person_id", personId),
    admin
      .from("supporter_activities")
      .select("activity_type, status, occurred_on")
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .neq("activity_type", "donation_pledge"),
    admin
      .from("rsvps")
      .select(
        "id, status, shift_id, event_id, created_at, updated_at, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
        { count: "exact" },
      )
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(0, PAGE_LIMIT - 1),
    activitiesPageQuery
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(0, PAGE_LIMIT - 1),
    callHistoryQuery,
    admin
      .from("people")
      .select("id")
      .eq("org_id", org.id)
      .eq("referrer_person_id", personId)
      .neq("id", personId),
    admin
      .from("rsvps")
      .select("person_id")
      .eq("org_id", org.id)
      .eq("referrer_person_id", personId)
      .neq("person_id", personId),
  ]);

  const recruitedIds = new Set<string>();
  for (const r of recruitedPeopleRes.data ?? []) {
    recruitedIds.add(r.id);
  }
  for (const r of recruitedRsvpsRes.data ?? []) {
    recruitedIds.add(r.person_id);
  }
  const recruitedCount = recruitedIds.size;

  const normalizedRsvps = (allRsvpsEngRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    return {
      shiftId: row.shift_id,
      status: row.status,
      shiftStatus: shift.status,
      shiftStartsAt: shift.starts_at,
    };
  });

  const orgToday = formatOrgLocalDate(new Date(), org.timezone);
  const engagement = computeSupporterEngagement({
    createdAt: person.created_at,
    orgTimezone: org.timezone,
    orgToday,
    lapsedDays: 30,
    doNotContact: person.do_not_contact,
    rsvps: normalizedRsvps,
    activities: (allActivitiesEngRes.data ?? []).map((row) => ({
      activityType: row.activity_type,
      status: row.status,
      occurredOn: row.occurred_on,
    })),
  });

  const reliability = computeSupporterReliability({
    orgTimezone: org.timezone,
    rsvps: normalizedRsvps,
  });

  const isEmailSuppressed = Boolean(suppressionRes.data);
  const contactability: ProfileContactability = {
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

  const initialTags: ProfileTagItem[] = (personTagsRes.data ?? []).map((row) => {
    const tag = Array.isArray(row.supporter_tags)
      ? row.supporter_tags[0]!
      : row.supporter_tags;
    return { id: tag.id, name: tag.name, slug: tag.slug, color: tag.color };
  });

  const orgTags: ProfileTagItem[] = (orgTagsRes.data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    color: t.color,
  }));

  const initialExternalIds: ProfileExternalIdItem[] = (
    externalIdsRes.data ?? []
  ).map((e) => ({
    id: e.id,
    system: e.system,
    external_id: e.external_id,
    created_at: e.created_at,
    updated_at: e.updated_at,
  }));

  const initialRsvps: ProfileRsvpItem[] = (rsvpsPageRes.data ?? []).map(
    (row) => {
      const shiftRaw = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
      const eventRaw = Array.isArray(shiftRaw.events)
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
        event: eventRaw,
      };
    },
  );

  const initialActivities: ProfileActivityItem[] = (
    activitiesPageRes.data ?? []
  ).map((act) => ({ ...act }));

  const initialCallHistory: ProfileCallHistoryItem[] = (
    callHistoryRes.data ?? []
  ).map((row) => {
    const sess = Array.isArray(row.call_sessions)
      ? row.call_sessions[0]
      : row.call_sessions;
    return {
      id: row.id,
      session_id: row.session_id,
      session_title: sess?.title ?? "Call session",
      session_type: row.session_type,
      disposition: row.disposition,
      notes: row.notes,
      callback_at: row.callback_at,
      pledge_amount_cents: canAccessFinancials ? row.pledge_amount_cents : null,
      rsvp_shift_id: row.rsvp_shift_id,
      created_at: row.created_at,
    };
  });

  const rsvpsTotal = rsvpsPageRes.count ?? 0;
  const activitiesTotal = activitiesPageRes.count ?? 0;

  return (
    <SupporterProfileClient
      orgSlug={org.slug}
      orgTimezone={org.timezone}
      orgToday={orgToday}
      isSuspended={org.status !== "active"}
      canWrite={canWrite}
      canDelete={canDelete}
      canClearDnc={canClearDnc}
      canAccessFinancials={canAccessFinancials}
      needsFinancialMfaStepUp={needsFinancialMfaStepUp}
      mfaStepUpHref={mfaStepUpHref}
      initialPerson={sanitizeStaffPersonRow({
        ...person,
        next_follow_up_note:
          effectiveRole === "platform_admin"
            ? null
            : person.next_follow_up_note,
      })}
      recruitedCount={recruitedCount}
      initialPortalActivated={Boolean(portalRes.data)}
      initialReferralUrl={
        person.referral_code
          ? buildOrgReferralUrl(org.slug, person.referral_code)
          : null
      }
      initialTags={initialTags}
      orgTags={orgTags}
      initialExternalIds={initialExternalIds}
      referrer={referrerRes.data ?? null}
      staffOwners={staffOwners}
      initialReliability={reliability}
      initialContactability={contactability}
      initialEngagement={engagement}
      initialRsvps={initialRsvps}
      initialRsvpsPagination={{
        offset: 0,
        limit: PAGE_LIMIT,
        total_count: rsvpsTotal,
        has_more: PAGE_LIMIT < rsvpsTotal,
      }}
      initialActivities={initialActivities}
      initialActivitiesPagination={{
        offset: 0,
        limit: PAGE_LIMIT,
        total_count: activitiesTotal,
        has_more: PAGE_LIMIT < activitiesTotal,
      }}
      initialCallHistory={initialCallHistory}
    />
  );
}
