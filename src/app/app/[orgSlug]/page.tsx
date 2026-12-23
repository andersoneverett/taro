import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  CaptainCandidatesCard,
  type CaptainCandidateRow,
} from "@/components/captain-candidates-card";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  loadOrgStaffOwners,
  type OrgStaffOwnerOption,
} from "@/lib/crm/supporter-data";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { formatOrgStatusLabel, formatShiftTimeRange, formatTimezoneLabel } from "@/lib/ui/format";
import type { LiveRateWarning, PaceHealthStatus } from "@/lib/win-plan";
import { loadWinPlanDashboardData, type WinPlanDashboardData } from "@/lib/win-plan-data";

interface OrgOverviewPageProps {
  params: Promise<{ orgSlug: string }>;
}

const PACE_BADGE_CLASSES: Record<PaceHealthStatus, string> = {
  "On Track": "border-emerald-300 bg-emerald-50 text-emerald-900",
  "Goal Reached": "border-emerald-300 bg-emerald-100 text-emerald-950",
  Watch: "border-amber-300 bg-amber-50 text-amber-950",
  "Behind Pace": "border-red-300 bg-red-50 text-red-900",
  "No Recent Activity": "border-neutral-300 bg-neutral-100 text-neutral-800",
  "Election Day": "border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
  "Election Ended": "border-neutral-300 bg-neutral-100 text-neutral-700",
  "No Target": "border-neutral-300 bg-neutral-100 text-neutral-700",
};

const WARNING_LABELS: Record<LiveRateWarning, string> = {
  zero_contact_rate: "Contact rate hit 0% past 50 attempts (using plan benchmark).",
  zero_support_id_rate: "Support ID rate hit 0% past 25 contacts (using plan benchmark).",
  zero_contacts_per_attendance:
    "Contacts per volunteer attendance hit 0 past 5 attendances (using plan benchmark).",
};

export default async function OrgOverviewPage({ params }: OrgOverviewPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, name, slug, brand_color, timezone, status")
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canConfigureWinPlan =
    effectiveRole === "admin" || effectiveRole === "platform_admin";
  const canSeeCaptainNames = canConfigureWinPlan;

  const nowIso = new Date().toISOString();
  let winPlanError: unknown = null;
  const [publishedRes, shiftsRes, rsvpsRes, winPlanResult] = await Promise.all([
    admin
      .from("events")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("status", "published"),
    admin
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("status", "active")
      .gte("ends_at", nowIso),
    admin
      .from("rsvps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .in("status", ["confirmed", "attended"]),
    loadWinPlanDashboardData(org.id, auth.userId).catch((err): WinPlanDashboardData | null => {
      winPlanError = err;
      return null;
    }),
  ]);

  if (publishedRes.error || shiftsRes.error || rsvpsRes.error || !winPlanResult) {
    logger.error("org_overview_load_failed", {
      orgId: org.id,
      publishedError: publishedRes.error?.message,
      shiftsError: shiftsRes.error?.message,
      rsvpsError: rsvpsRes.error?.message,
      winPlanError: winPlanError instanceof Error ? winPlanError.message : winPlanError,
    });
    return <QueryErrorState title="Couldn't load workspace overview" />;
  }

  const publishedEventCount = publishedRes.count;
  const upcomingShiftCount = shiftsRes.count;
  const activeRsvpCount = rsvpsRes.count;
  const winPlan = winPlanResult;

  let captainCandidateRows: CaptainCandidateRow[] = [];
  let staffOwners: OrgStaffOwnerOption[] = [];
  if (canSeeCaptainNames && winPlan.captainCandidates.length > 0) {
    const topCandidates = winPlan.captainCandidates.slice(0, 5);
    const [metaRes, owners] = await Promise.all([
      admin
        .from("people")
        .select("id, owner_person_id, next_action_at")
        .eq("org_id", org.id)
        .in(
          "id",
          topCandidates.map((c) => c.person_id),
        ),
      loadOrgStaffOwners(org.id),
    ]);
    const metaById = new Map(
      (metaRes.data ?? []).map((row) => [row.id, row]),
    );
    captainCandidateRows = topCandidates.map((person) => {
      const meta = metaById.get(person.person_id);
      return {
        person_id: person.person_id,
        first_name: person.first_name,
        last_name: person.last_name,
        attended_shift_count: person.attended_shift_count,
        owner_person_id: meta?.owner_person_id ?? null,
        next_action_at: meta?.next_action_at ?? null,
      };
    });
    staffOwners = owners;
  }

  const kpis = [
    {
      label: "Published Events",
      value: publishedEventCount ?? 0,
      hint: "Live on your public page",
    },
    {
      label: "Upcoming Active Shifts",
      value: upcomingShiftCount ?? 0,
      hint: `In ${formatTimezoneLabel(org.timezone)}`,
    },
    {
      label: "Active RSVPs",
      value: activeRsvpCount ?? 0,
      hint: "Confirmed & attended",
    },
  ];

  const hasNeedsAttention =
    winPlan.underfilledShifts.length > 0 || winPlan.captainCandidateCount > 0;

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div
          className="h-1.5"
          style={{ backgroundColor: org.brand_color }}
          aria-hidden="true"
        />
        <div className="flex flex-wrap items-start justify-between gap-4 p-6 sm:p-8">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Workspace Overview
            </p>
            <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              {org.name}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-[var(--brand-muted)]">
              <code className="rounded bg-[var(--brand-surface)] px-2 py-0.5 font-mono text-[var(--brand-primary)]">
                /{org.slug}
              </code>
              <span>·</span>
              <span>{formatTimezoneLabel(org.timezone)}</span>
              <span>·</span>
              <span
                className={`inline-flex rounded-full border px-2 py-0.5 font-semibold capitalize ${
                  org.status === "active"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-amber-300 bg-amber-100 text-amber-950"
                }`}
              >
                {formatOrgStatusLabel(org.status)}
              </span>
            </div>
          </div>

          {org.status === "active" ? (
            <Link
              href={`/${org.slug}`}
              target="_blank"
              className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              View Public Page ↗
            </Link>
          ) : null}
        </div>
      </section>

      <section
        className="grid grid-cols-1 gap-4 sm:grid-cols-3"
        aria-label="Workspace metrics"
      >
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm"
          >
            <p className="text-xs font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
              {kpi.label}
            </p>
            <p className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              {kpi.value}
            </p>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">{kpi.hint}</p>
          </div>
        ))}
      </section>

      {/* Pacing Snapshot Strip */}
      <section
        aria-label="Pacing snapshot"
        className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Pacing Snapshot
            </h2>
            {!winPlan.isDefault ? (
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                Election date: {winPlan.settings.electionDate} · Operational planning estimate
              </p>
            ) : null}
          </div>
          {!winPlan.isDefault ? (
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex rounded-full border px-3 py-1 text-xs font-bold ${PACE_BADGE_CLASSES[winPlan.summary.paceHealth]}`}
              >
                {winPlan.summary.paceHealth}
              </span>
              <Link
                href={`/app/${org.slug}/win-plan`}
                className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
              >
                Open Win Plan →
              </Link>
            </div>
          ) : null}
        </div>

        {winPlan.isDefault ? (
          <div className="mt-4 flex flex-col gap-4 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-base font-bold text-[var(--brand-ink)]">
                Set up your Win Plan
              </p>
              <p className="mt-1 text-sm text-[var(--brand-muted)]">
                {canConfigureWinPlan
                  ? "Configure your election date, voter universe, and turnout goal to unlock live pacing and weekly volunteer attendance targets."
                  : "A workspace admin has not saved a Win Plan yet. Once configured, pacing metrics will appear here."}
              </p>
              {winPlan.totals.attempts > 0 || winPlan.totals.contacts > 0 ? (
                <p className="mt-2 text-xs font-semibold text-[var(--brand-primary)]">
                  Field activity logged so far: {winPlan.totals.contacts.toLocaleString()} contacts across {winPlan.totals.attempts.toLocaleString()} attempts.
                </p>
              ) : null}
            </div>
            {canConfigureWinPlan ? (
              <Link
                href={`/app/${org.slug}/win-plan`}
                className="inline-flex min-h-[42px] shrink-0 items-center justify-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
              >
                Set up Win Plan →
              </Link>
            ) : null}
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {winPlan.summary.liveRateWarnings.length > 0 ? (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
              >
                <p className="font-bold">Using plan benchmarks for pacing:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {winPlan.summary.liveRateWarnings.map((warning) => (
                    <li key={warning}>{WARNING_LABELS[warning]}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--brand-muted)]">
                    Contacts Progress
                  </span>
                  <span className="font-mono font-bold text-[var(--brand-primary)]">
                    {winPlan.summary.contactsProgressPct}%
                  </span>
                </div>
                <p className="mt-1.5 text-lg font-bold text-[var(--brand-ink)]">
                  {winPlan.totals.contacts.toLocaleString()} /{" "}
                  {winPlan.summary.requiredContacts.toLocaleString()}
                </p>
                <div
                  className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white ring-1 ring-[var(--brand-border)]"
                  role="progressbar"
                  aria-valuenow={winPlan.summary.contactsProgressPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-[var(--brand-primary)] transition-all"
                    style={{ width: `${winPlan.summary.contactsProgressPct}%` }}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <p className="text-xs font-semibold text-[var(--brand-muted)]">
                  {winPlan.summary.requiredAttendancesPerWeek !== null
                    ? "Weekly Attendance Pace"
                    : "Remaining Contacts"}
                </p>
                {winPlan.summary.requiredAttendancesPerWeek !== null ? (
                  <>
                    <p className="mt-1.5 text-lg font-bold text-[var(--brand-ink)]">
                      {winPlan.summary.rollingAttendancesPerWeek} /{" "}
                      {winPlan.summary.requiredAttendancesPerWeek}
                    </p>
                    <p className="mt-1 text-xs text-[var(--brand-muted)]">
                      volunteer check-ins per week (past 14 days, field shifts only)
                    </p>
                  </>
                ) : (
                  <>
                    <p className="mt-1.5 text-lg font-bold text-[var(--brand-ink)]">
                      {winPlan.summary.contactsRemaining.toLocaleString()}
                    </p>
                    <p className="mt-1 text-xs text-[var(--brand-muted)]">
                      {winPlan.summary.paceHealth === "Election Day"
                        ? "contacts remaining today (Election Day)"
                        : "contacts remaining vs. plan goal"}
                    </p>
                  </>
                )}
              </div>

              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <p className="text-xs font-semibold text-[var(--brand-muted)]">
                  Days to Election
                </p>
                <p className="mt-1.5 text-lg font-bold text-[var(--brand-ink)]">
                  {winPlan.summary.daysRemaining}
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  {winPlan.summary.daysRemaining === 0
                    ? winPlan.settings.electionDate === winPlan.todayDate
                      ? "Today is Election Day"
                      : "Election date has passed"
                    : `~${winPlan.summary.weeksRemainingForTarget} wk remaining`}
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Needs Attention Card */}
      <section
        aria-label="Needs attention"
        className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
      >
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Needs Attention
        </h2>

        {!hasNeedsAttention ? (
          <div className="mt-4 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-5 text-sm text-[var(--brand-muted)]">
            No items to flag
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Underfilled Shifts */}
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[var(--brand-ink)]">
                  Underfilled Shifts (Next 72h)
                </h3>
                <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-950">
                  {winPlan.underfilledShifts.length}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                Published shifts below 50% capacity (confirmed &amp; attended only).
              </p>

              {winPlan.underfilledShifts.length === 0 ? (
                <p className="mt-3 text-xs text-[var(--brand-muted)]">
                  All upcoming shifts are at least half full.
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {winPlan.underfilledShifts.map((shift) => {
                    const content = (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--brand-ink)]">
                            {shift.event_title}
                          </p>
                          <p className="text-xs text-[var(--brand-muted)]">
                            {formatShiftTimeRange(
                              shift.starts_at,
                              shift.ends_at,
                              org.timezone,
                            )}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 font-mono text-xs font-bold text-amber-950">
                          {shift.taken_spots} / {shift.capacity}
                        </span>
                      </div>
                    );

                    return (
                      <li key={shift.shift_id}>
                        {membership ? (
                          <Link
                            href={`/app/${org.slug}/events/${shift.event_id}`}
                            className="block rounded-lg border border-[var(--brand-border)] bg-white p-3 transition-colors hover:border-[var(--brand-primary)]"
                          >
                            {content}
                          </Link>
                        ) : (
                          <div className="rounded-lg border border-[var(--brand-border)] bg-white p-3">
                            {content}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Future Shift Captains */}
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[var(--brand-ink)]">
                  Future Shift Captains
                </h3>
                <span className="inline-flex rounded-full bg-[var(--brand-surface)] px-2 py-0.5 text-xs font-bold text-[var(--brand-primary)]">
                  {winPlan.captainCandidateCount}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                Volunteers with 2+ distinct attended shifts (potential leadership signal).
              </p>

              {winPlan.captainCandidateCount === 0 ? (
                <p className="mt-3 text-xs text-[var(--brand-muted)]">
                  Volunteers who check in to 2 or more shifts appear here as potential shift captains.
                </p>
              ) : canSeeCaptainNames ? (
                <CaptainCandidatesCard
                  orgSlug={org.slug}
                  canWrite={effectiveRole === "admin" && org.status === "active"}
                  canViewAllPeopleLink={effectiveRole === "admin"}
                  candidates={captainCandidateRows}
                  staffOwners={staffOwners}
                />
              ) : (
                <div className="mt-3 rounded-lg border border-[var(--brand-border)] bg-white p-3 text-sm text-[var(--brand-ink)]">
                  <span className="font-bold">{winPlan.captainCandidateCount}</span>{" "}
                  volunteer{winPlan.captainCandidateCount === 1 ? "" : "s"} eligible.
                  <span className="block pt-1 text-xs text-[var(--brand-muted)]">
                    Individual volunteer names are visible to organization admins only.
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Quick Actions
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Link
            href={`/app/${org.slug}/win-plan`}
            className="rounded-xl border border-[var(--brand-primary)]/30 bg-[var(--brand-surface)] p-4 transition-colors hover:border-[var(--brand-primary)]"
          >
            <p className="text-sm font-bold text-[var(--brand-primary)]">
              Win Plan &amp; Pacing →
            </p>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Track win number, calibrated rates, and weekly targets.
            </p>
          </Link>

          <Link
            href={`/app/${org.slug}/field-log`}
            className="rounded-xl border border-[var(--brand-accent)]/30 bg-emerald-50/70 p-4 transition-colors hover:border-[var(--brand-accent)]"
          >
            <p className="text-sm font-bold text-emerald-950">
              Field Activity Log →
            </p>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Record canvass, phonebank, and textbank shift results.
            </p>
          </Link>

          {membership ? (
            <Link
              href={`/app/${org.slug}/events`}
              className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
            >
              <p className="text-sm font-bold text-[var(--brand-ink)]">
                Manage Events &amp; Shifts →
              </p>
              <p className="mt-1 text-xs text-[var(--brand-muted)]">
                Create, duplicate, edit shifts, and run check-in.
              </p>
            </Link>
          ) : null}

          {effectiveRole === "admin" ? (
            <>
              <Link
                href={`/app/${org.slug}/people`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  People &amp; CSV Export →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Search volunteer records and export full org CSV.
                </p>
              </Link>
              <Link
                href={`/app/${org.slug}/members`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  Manage Team →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Invite organizers and manage admin roles.
                </p>
              </Link>
              <Link
                href={`/app/${org.slug}/settings`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  Workspace Settings →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Update brand color, timezone, logo, and donate link.
                </p>
              </Link>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
