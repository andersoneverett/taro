import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PoweredByTaro } from "@/components/brand";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { formatShiftTimeRange } from "@/lib/ui/format";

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
  const orgToday = formatOrgLocalDate(new Date(), org.timezone);

  const [
    profileRes,
    attendedCountRes,
    confirmedForUpcomingRes,
    visibleActivitiesCountRes,
    rsvpsSliceRes,
    activitiesSliceRes,
  ] = await Promise.all([
    admin
      .from("people")
      .select("id, first_name, last_name, email, reminders_opt_out, created_at")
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
      .select("shifts!inner(status, starts_at)")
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
      )
      .eq("org_id", org.id)
      .eq("person_id", personId)
      .eq("visibility", "supporter_visible")
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50),
  ]);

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

  let upcomingShifts = 0;
  for (const row of confirmedForUpcomingRes.data ?? []) {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    if (
      shift.status === "active" &&
      formatOrgLocalDate(shift.starts_at, org.timezone) >= orgToday
    ) {
      upcomingShifts += 1;
    }
  }

  const attendedShifts = attendedCountRes.count ?? 0;
  const totalActivities = visibleActivitiesCountRes.count ?? 0;

  const rsvps = (rsvpsSliceRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const event = Array.isArray(shift.events) ? shift.events[0]! : shift.events;
    const localDate = formatOrgLocalDate(shift.starts_at, org.timezone);
    const isUpcoming =
      row.status === "confirmed" &&
      shift.status === "active" &&
      localDate >= orgToday;
    return { id: row.id, status: row.status, shift, event, isUpcoming };
  });

  const upcomingList = rsvps.filter((r) => r.isUpcoming);
  const pastList = rsvps.filter((r) => !r.isUpcoming);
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

      {/* Upcoming Shifts */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Upcoming Shifts
        </h2>
        {upcomingList.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--brand-muted)]">
            No upcoming shifts yet.{" "}
            <Link
              href={`/${org.slug}`}
              className="font-semibold underline"
              style={{ color: org.brand_color }}
            >
              Browse upcoming events
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {upcomingList.map((row) => (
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
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-900 uppercase">
                  Confirmed
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Recent & Past Shifts */}
      {pastList.length > 0 ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-lg font-bold text-[var(--brand-ink)]">
            Past Shifts
          </h2>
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
                <span className="rounded-full bg-[var(--brand-canvas)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                  {row.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Supporter-Visible Activities */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Campaign Activities
        </h2>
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
                    {act.occurred_on}
                  </p>
                </div>
                <span className="rounded-full bg-[var(--brand-canvas)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                  {act.status}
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
