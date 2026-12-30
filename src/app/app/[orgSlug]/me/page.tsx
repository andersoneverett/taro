import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Volunteer Portal",
};
import { PoweredByTaro } from "@/components/brand";
import { QueryErrorState } from "@/components/query-error-state";
import {
  SupporterMeSelfService,
  type PortalUpcomingRsvpItem,
} from "@/components/supporter-me-self-service";
import { SupporterShareKit } from "@/components/supporter-share-kit";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  formatActivityStatusLabel,
  formatRsvpStatusLabel,
  formatShiftTimeRange,
  formatShortDate,
} from "@/lib/ui/format";

interface SupporterMePageProps {
  params: Promise<{ orgSlug: string }>;
}

const ACTIVITY_LABELS: Record<string, string> = {
  yard_sign: "Yard Sign",
  house_party: "House Party",
  donation_pledge: "Contribution Pledge",
  endorsement: "Endorsement",
  outreach_touch: "Outreach",
  custom: "Activity",
};

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

/**
 * Supporter "Your Impact" Portal (/app/[orgSlug]/me).
 * Strictly allowlisted projection — NEVER selects or renders people.notes,
 * unsubscribe_token_hash, staff_only activities, or supporter_activities.notes.
 */
export default async function SupporterMePage({ params }: SupporterMePageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/me`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, logo_url, external_donate_url, timezone, status",
    )
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const personAccount = auth.personAccounts.find((pa) => pa.org.id === org.id);

  if (!membership && !personAccount) {
    redirect("/app");
  }
  if (membership?.role === "admin" && auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/me`));
  }

  if (!personAccount) {
    return (
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div
          className="h-2"
          style={{ backgroundColor: org.brand_color }}
          aria-hidden="true"
        />
        <div className="p-8 text-center">
          <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
            No supporter profile linked yet
          </h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-[var(--brand-muted)]">
            Your staff account does not have a matching supporter record in{" "}
            <strong>{org.name}</strong> yet. Sign up for an event to start
            tracking your volunteer impact.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link
              href={`/app/${org.slug}`}
              className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Back to Workspace
            </Link>
            <Link
              href={`/${org.slug}`}
              className="inline-flex min-h-[42px] items-center rounded-xl px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90"
              style={{ backgroundColor: org.brand_color }}
            >
              Browse Events
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const personId = personAccount.personId;
  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const orgToday = formatOrgLocalDate(now, org.timezone);

  const [
    profileRes,
    attendedCountRes,
    confirmedForUpcomingRes,
    visibleActivitiesCountRes,
    rsvpsSliceRes,
    activitiesSliceRes,
    recruitedPeopleRes,
    recruitedRsvpsRes,
  ] = await Promise.all([
    admin
      .from("people")
      .select(
        "id, first_name, last_name, email, phone, preferred_language, availability, interests, preferred_contact_method, reminders_opt_out, broadcast_opt_out, referral_code, created_at",
      )
      .eq("id", personId)
      .eq("org_id", org.id)
      .maybeSingle(),
    admin
      .from("rsvps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .eq("status", "attended"),
    admin
      .from("rsvps")
      .select(
        "id, status, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
      )
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .eq("status", "confirmed"),
    admin
      .from("supporter_activities")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .eq("visibility", "supporter_visible")
      .in("status", ["planned", "completed"]),
    admin
      .from("rsvps")
      .select(
        "id, status, shift_id, event_id, created_at, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
        { count: "exact" },
      )
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50),
    admin
      .from("supporter_activities")
      .select(
        "id, activity_type, status, occurred_on, title, amount_cents, created_at",
        { count: "exact" },
      )
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .eq("visibility", "supporter_visible")
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50),
    // Aggregate-only referral IDs — never expose peer details to supporter portal.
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

  const meErr =
    profileRes.error ??
    attendedCountRes.error ??
    confirmedForUpcomingRes.error ??
    visibleActivitiesCountRes.error ??
    rsvpsSliceRes.error ??
    activitiesSliceRes.error;
  if (meErr) {
    logger.error("Failed to load supporter portal", {
      route: "/app/[orgSlug]/me",
      org_id: org.id,
      pg_code: meErr.code ?? "unknown",
      message: meErr.message,
    });
    return <QueryErrorState title="Couldn't load your volunteer profile" />;
  }

  const profile = profileRes.data;
  if (!profile) {
    redirect("/app");
  }

  const upcomingList = (confirmedForUpcomingRes.data ?? [])
    .map((row) => {
      const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
      const event = Array.isArray(shift.events) ? shift.events[0]! : shift.events;
      return { id: row.id, status: row.status, shift, event };
    })
    .filter(
      (row) =>
        row.event.status === "published" &&
        row.shift.status === "active" &&
        Date.parse(row.shift.starts_at) > nowMs,
    )
    .sort((a, b) => a.shift.starts_at.localeCompare(b.shift.starts_at));

  const upcomingEventIds = [...new Set(upcomingList.map((r) => r.event.id))];
  const personActiveShiftIds = new Set(
    (rsvpsSliceRes.data ?? [])
      .filter((r) => r.status !== "cancelled")
      .map((r) => r.shift_id),
  );
  for (const u of upcomingList) {
    personActiveShiftIds.add(u.shift.id);
  }

  const siblingShiftsByEvent = new Map<
    string,
    PortalUpcomingRsvpItem["available_shifts"]
  >();

  if (upcomingEventIds.length > 0) {
    const { data: siblingShifts } = await admin
      .from("shifts")
      .select("id, event_id, starts_at, ends_at, capacity")
      .eq("org_id", org.id)
      .in("event_id", upcomingEventIds)
      .eq("status", "active")
      .gt("starts_at", nowIso)
      .order("starts_at", { ascending: true });

    const shiftIds = (siblingShifts ?? []).map((s) => s.id);
    const activeCountByShift = new Map<string, number>();
    if (shiftIds.length > 0) {
      const { data: activeRsvps } = await admin
        .from("rsvps")
        .select("shift_id")
        .eq("org_id", org.id)
        .in("shift_id", shiftIds)
        .in("status", ["confirmed", "attended", "no_show"]);
      for (const ar of activeRsvps ?? []) {
        activeCountByShift.set(
          ar.shift_id,
          (activeCountByShift.get(ar.shift_id) ?? 0) + 1,
        );
      }
    }
    for (const s of siblingShifts ?? []) {
      const count = activeCountByShift.get(s.id) ?? 0;
      const list = siblingShiftsByEvent.get(s.event_id) ?? [];
      list.push({
        id: s.id,
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        capacity: s.capacity,
        active_rsvp_count: count,
        is_full: s.capacity !== null && count >= s.capacity,
      });
      siblingShiftsByEvent.set(s.event_id, list);
    }
  }

  const upcomingForPortal: PortalUpcomingRsvpItem[] = upcomingList.map((u) => ({
    id: u.id,
    shift_id: u.shift.id,
    event_id: u.event.id,
    shift: {
      id: u.shift.id,
      starts_at: u.shift.starts_at,
      ends_at: u.shift.ends_at,
      status: u.shift.status,
    },
    event: {
      id: u.event.id,
      title: u.event.title,
      status: u.event.status,
    },
    available_shifts: (siblingShiftsByEvent.get(u.event.id) ?? []).filter(
      (s) => s.id !== u.shift.id && !personActiveShiftIds.has(s.id),
    ),
  }));

  const upcomingShifts = (confirmedForUpcomingRes.data ?? [])
    .map((row) => {
      const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
      return shift;
    })
    .filter(
      (shift) =>
        shift.status === "active" &&
        formatOrgLocalDate(shift.starts_at, org.timezone) >= orgToday,
    ).length;
  const attendedShifts = attendedCountRes.count ?? 0;
  const totalActivities = visibleActivitiesCountRes.count ?? 0;
  const totalRsvpCount = rsvpsSliceRes.count ?? (rsvpsSliceRes.data ?? []).length;
  const totalVisibleActivitiesCount =
    activitiesSliceRes.count ?? (activitiesSliceRes.data ?? []).length;

  const upcomingIds = new Set(upcomingList.map((r) => r.id));
  const pastList = (rsvpsSliceRes.data ?? [])
    .filter((row) => !upcomingIds.has(row.id))
    .map((row) => {
      const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
      const event = Array.isArray(shift.events) ? shift.events[0]! : shift.events;
      return { id: row.id, status: row.status, shift, event };
    });
  const visibleActivities = activitiesSliceRes.data ?? [];

  return (
    <div className="space-y-6">
      {/* Branded Hero */}
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div
          className="h-2.5"
          style={{ backgroundColor: org.brand_color }}
          aria-hidden="true"
        />
        <div className="flex flex-wrap items-center justify-between gap-4 p-6 sm:p-8">
          <div>
            <p
              className="text-xs font-bold tracking-widest uppercase"
              style={{ color: org.brand_color }}
            >
              {org.name} · Your Impact
            </p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)] sm:text-3xl">
              Welcome back, {profile.first_name}
            </h1>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              {profile.email}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {org.external_donate_url ? (
              <a
                href={org.external_donate_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Support the Campaign
              </a>
            ) : null}
            <Link
              href={`/${org.slug}`}
              className="inline-flex min-h-[42px] items-center rounded-xl px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90"
              style={{ backgroundColor: org.brand_color }}
            >
              Browse Events
            </Link>
          </div>
        </div>
      </section>

      {/* Impact KPI Tiles */}
      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
          <p className="text-xs font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
            Attended Shifts
          </p>
          <p
            className="mt-2 text-3xl font-bold"
            style={{ color: org.brand_color }}
          >
            {attendedShifts}
          </p>
        </div>
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
          <p className="text-xs font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
            Upcoming Shifts
          </p>
          <p
            className="mt-2 text-3xl font-bold"
            style={{ color: org.brand_color }}
          >
            {upcomingShifts}
          </p>
        </div>
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
          <p className="text-xs font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
            Activities
          </p>
          <p
            className="mt-2 text-3xl font-bold"
            style={{ color: org.brand_color }}
          >
            {totalActivities}
          </p>
        </div>
      </section>

      {/* Personal Share Kit (aggregate count only — zero peer PII) */}
      {(() => {
        const baseUrl = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
        const slugEnc = encodeURIComponent(org.slug);
        const codeEnc = profile.referral_code
          ? encodeURIComponent(profile.referral_code)
          : null;
        return (
          <SupporterShareKit
            orgSlug={org.slug}
            orgName={org.name}
            orgStatus={org.status === "active" ? "active" : "suspended"}
            brandColor={org.brand_color}
            initialReferralCode={profile.referral_code ?? null}
            initialHubUrl={codeEnc ? `${baseUrl}/${slugEnc}?ref=${codeEnc}` : null}
            initialJoinUrl={codeEnc ? `${baseUrl}/${slugEnc}/join?ref=${codeEnc}` : null}
            recruitedCount={recruitedCount}
          />
        );
      })()}

      {/* Upcoming Shifts + Editable Profile & Preferences */}
      <SupporterMeSelfService
        orgSlug={org.slug}
        orgTimezone={org.timezone}
        orgStatus={org.status === "active" ? "active" : "suspended"}
        brandColor={org.brand_color}
        initialProfile={{
          id: profile.id,
          first_name: profile.first_name,
          last_name: profile.last_name,
          email: profile.email,
          phone: profile.phone,
          preferred_language: profile.preferred_language,
          availability: profile.availability ?? [],
          interests: profile.interests ?? [],
          preferred_contact_method: profile.preferred_contact_method,
          reminders_opt_out: profile.reminders_opt_out,
          broadcast_opt_out: profile.broadcast_opt_out,
        }}
        initialUpcomingRsvps={upcomingForPortal}
      />

      {/* Recent & Past Shifts */}
      {pastList.length > 0 ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[var(--brand-ink)]">
              Past Shifts
            </h2>
            {totalRsvpCount > 50 ? (
              <p className="text-xs text-[var(--brand-muted)]">
                Showing latest 50 of {totalRsvpCount.toLocaleString()} RSVPs
              </p>
            ) : null}
          </div>
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {pastList.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3.5"
              >
                <div>
                  <p className="text-sm font-semibold text-[var(--brand-ink)]">
                    {row.event.title}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                    {formatShiftTimeRange(
                      row.shift.starts_at,
                      row.shift.ends_at,
                      org.timezone,
                    )}
                  </p>
                </div>
                <span className="rounded-full bg-[var(--brand-canvas)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--brand-muted)]">
                  {formatRsvpStatusLabel(row.status)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Supporter-Visible Activities */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[var(--brand-ink)]">
            Campaign Activities
          </h2>
          {totalVisibleActivitiesCount > 50 ? (
            <p className="text-xs text-[var(--brand-muted)]">
              Showing latest 50 of {totalVisibleActivitiesCount.toLocaleString()} activities
            </p>
          ) : null}
        </div>
        {visibleActivities.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--brand-muted)]">
            No activities logged yet.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {visibleActivities.map((act) => (
              <li
                key={act.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3.5"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-ink)] uppercase">
                      {ACTIVITY_LABELS[act.activity_type] ?? act.activity_type}
                    </span>
                    <span className="text-sm font-semibold text-[var(--brand-ink)]">
                      {act.title}
                    </span>
                    {act.amount_cents !== null ? (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900">
                        {formatCurrency(act.amount_cents)}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                    {formatShortDate(act.occurred_on)}
                  </p>
                </div>
                <span className="rounded-full bg-[var(--brand-canvas)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--brand-muted)]">
                  {formatActivityStatusLabel(act.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="flex justify-center pt-2 pb-4">
        <PoweredByTaro variant="horizontal" height={22} />
      </footer>
    </div>
  );
}
