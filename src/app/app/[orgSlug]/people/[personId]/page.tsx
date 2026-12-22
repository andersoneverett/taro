import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import {
  SupporterProfileClient,
  type ProfileActivityItem,
  type ProfileRsvpItem,
} from "@/components/supporter-profile-client";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import {
  computeSupporterEngagement,
  formatOrgLocalDate,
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
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);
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
      "id, org_id, first_name, last_name, email, phone, notes, reminders_opt_out, sms_consent, created_at, updated_at",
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
      "id, org_id, person_id, activity_type, status, occurred_on, title, notes, amount_cents, visibility, created_by, created_by_person_id, created_at, updated_at",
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
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .maybeSingle(),
    admin
      .from("rsvps")
      .select("status, shifts!inner(status, starts_at)")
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
  ]);

  const orgToday = formatOrgLocalDate(new Date(), org.timezone);
  const engagement = computeSupporterEngagement({
    createdAt: person.created_at,
    orgTimezone: org.timezone,
    orgToday,
    lapsedDays: 30,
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
      canAccessFinancials={canAccessFinancials}
      needsFinancialMfaStepUp={needsFinancialMfaStepUp}
      mfaStepUpHref={mfaStepUpHref}
      initialPerson={sanitizeStaffPersonRow(person)}
      initialPortalActivated={Boolean(portalRes.data)}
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
    />
  );
}
