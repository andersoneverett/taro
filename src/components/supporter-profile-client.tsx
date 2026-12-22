"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import type {
  StaffPersonProjection,
  SupporterEngagementSummary,
} from "@/lib/crm/supporter-data";
import { formatShiftTimeRange } from "@/lib/ui/format";

export interface ProfileRsvpItem {
  id: string;
  status: string;
  shift_id: string;
  event_id: string;
  created_at: string;
  updated_at: string;
  shift: {
    id: string;
    starts_at: string;
    ends_at: string;
    status: string;
  };
  event: {
    id: string;
    title: string;
    event_type: string;
    location_type: string;
    status: string;
  };
}

export interface ProfileActivityItem {
  id: string;
  org_id: string;
  person_id: string;
  activity_type: string;
  status: string;
  occurred_on: string;
  title: string;
  notes: string;
  amount_cents: number | null;
  visibility: string;
  created_by: string | null;
  created_by_person_id: string | null;
  created_at: string;
  updated_at: string;
}

interface OffsetPagination {
  offset: number;
  limit: number;
  total_count: number;
  has_more: boolean;
}

interface SupporterProfileClientProps {
  orgSlug: string;
  orgTimezone: string;
  orgToday: string;
  isSuspended: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canAccessFinancials: boolean;
  needsFinancialMfaStepUp: boolean;
  mfaStepUpHref: string;
  initialPerson: StaffPersonProjection;
  initialPortalActivated: boolean;
  initialEngagement: SupporterEngagementSummary;
  initialRsvps: ProfileRsvpItem[];
  initialRsvpsPagination: OffsetPagination;
  initialActivities: ProfileActivityItem[];
  initialActivitiesPagination: OffsetPagination;
}

const ACTIVITY_LABELS: Record<string, string> = {
  yard_sign: "Yard Sign",
  house_party: "House Party",
  donation_pledge: "Donation Pledge",
  endorsement: "Endorsement",
  outreach_touch: "Outreach Touch",
  custom: "Custom Activity",
};

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

export function SupporterProfileClient({
  orgSlug,
  orgTimezone,
  orgToday,
  isSuspended,
  canWrite,
  canDelete,
  canAccessFinancials,
  needsFinancialMfaStepUp,
  mfaStepUpHref,
  initialPerson,
  initialPortalActivated,
  initialEngagement,
  initialRsvps,
  initialRsvpsPagination,
  initialActivities,
  initialActivitiesPagination,
}: SupporterProfileClientProps) {
  const router = useRouter();
  const [person, setPerson] = useState(initialPerson);
  const [portalActivated] = useState(initialPortalActivated);
  const [engagement, setEngagement] = useState(initialEngagement);
  const [rsvps, setRsvps] = useState(initialRsvps);
  const [rsvpsPage, setRsvpsPage] = useState(initialRsvpsPagination);
  const [activities, setActivities] = useState(initialActivities);
  const [activitiesPage, setActivitiesPage] = useState(
    initialActivitiesPagination,
  );

  const [editingContact, setEditingContact] = useState(false);
  const [firstName, setFirstName] = useState(person.first_name);
  const [lastName, setLastName] = useState(person.last_name);
  const [phone, setPhone] = useState(person.phone ?? "");
  const [notes, setNotes] = useState(person.notes);
  const [savingProfile, setSavingProfile] = useState(false);
  const [confirmDeletePerson, setConfirmDeletePerson] = useState(false);

  const [actType, setActType] = useState("outreach_touch");
  const [actStatus, setActStatus] = useState<"completed" | "planned" | "cancelled">(
    "completed",
  );
  const [actDate, setActDate] = useState(orgToday);
  const [actTitle, setActTitle] = useState("");
  const [actAmountDollars, setActAmountDollars] = useState("");
  const [actVisibility, setActVisibility] = useState<
    "staff_only" | "supporter_visible"
  >("staff_only");
  const [actNotes, setActNotes] = useState("");
  const [busyActivity, setBusyActivity] = useState(false);

  const [editingActivityId, setEditingActivityId] = useState<string | null>(
    null,
  );
  const [editActStatus, setEditActStatus] = useState<
    "completed" | "planned" | "cancelled"
  >("completed");
  const [editActDate, setEditActDate] = useState("");
  const [editActTitle, setEditActTitle] = useState("");
  const [editActAmountDollars, setEditActAmountDollars] = useState("");
  const [editActVisibility, setEditActVisibility] = useState<
    "staff_only" | "supporter_visible"
  >("staff_only");
  const [editActNotes, setEditActNotes] = useState("");

  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function refreshProfile() {
    const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      person: StaffPersonProjection;
      engagement: SupporterEngagementSummary;
      rsvps: ProfileRsvpItem[];
      rsvps_pagination: OffsetPagination;
      activities: ProfileActivityItem[];
      activities_pagination: OffsetPagination;
    };
    setPerson(data.person);
    setFirstName(data.person.first_name);
    setLastName(data.person.last_name);
    setPhone(data.person.phone ?? "");
    setNotes(data.person.notes);
    setEngagement(data.engagement);
    setRsvps(data.rsvps);
    setRsvpsPage(data.rsvps_pagination);
    setActivities(data.activities);
    setActivitiesPage(data.activities_pagination);
  }

  async function savePersonDetails(e?: FormEvent<HTMLFormElement>) {
    if (e) e.preventDefault();
    if (!canWrite) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          phone: phone.trim() || null,
          notes,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        person?: StaffPersonProjection;
      };
      if (!res.ok || !data.person) {
        setError(data.error ?? "Failed to save supporter details.");
        return;
      }
      setPerson(data.person);
      setEditingContact(false);
      setFeedback("Supporter profile saved.");
    } catch {
      setError("Network error while saving profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleMarkContactedToday() {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activity_type: "outreach_touch",
            status: "completed",
            occurred_on: orgToday,
            title: "Outreach touch",
            notes: "",
            amount_cents: null,
            visibility: "staff_only",
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to record outreach touch.");
        return;
      }
      setFeedback("Marked contacted today.");
      await refreshProfile();
    } catch {
      setError("Network error while logging outreach touch.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleLogActivity(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);

    let amountCents: number | null = null;
    if (actType === "donation_pledge") {
      const numeric = Number.parseFloat(actAmountDollars);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setError("Enter a valid positive pledge amount in dollars.");
        setBusyActivity(false);
        return;
      }
      amountCents = Math.round(numeric * 100);
    }

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activity_type: actType,
            status: actStatus,
            occurred_on: actDate,
            title: actTitle,
            notes: actNotes,
            amount_cents: amountCents,
            visibility: actVisibility,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to log activity.");
        return;
      }
      setActTitle("");
      setActAmountDollars("");
      setActNotes("");
      setActVisibility("staff_only");
      setActStatus("completed");
      setActDate(orgToday);
      setFeedback("Activity logged.");
      await refreshProfile();
    } catch {
      setError("Network error while logging activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  function startEditActivity(act: ProfileActivityItem) {
    setEditingActivityId(act.id);
    setEditActStatus(act.status as "completed" | "planned" | "cancelled");
    setEditActDate(act.occurred_on);
    setEditActTitle(act.title);
    setEditActAmountDollars(
      act.amount_cents !== null ? (act.amount_cents / 100).toFixed(2) : "",
    );
    setEditActVisibility(
      act.visibility as "staff_only" | "supporter_visible",
    );
    setEditActNotes(act.notes);
  }

  async function saveEditedActivity(act: ProfileActivityItem) {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);

    let amountCents: number | null = null;
    if (act.activity_type === "donation_pledge") {
      const numeric = Number.parseFloat(editActAmountDollars);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setError("Enter a valid positive pledge amount in dollars.");
        setBusyActivity(false);
        return;
      }
      amountCents = Math.round(numeric * 100);
    }

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities/${act.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: editActStatus,
            occurred_on: editActDate,
            title: editActTitle,
            notes: editActNotes,
            amount_cents: amountCents,
            visibility: editActVisibility,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update activity.");
        return;
      }
      setEditingActivityId(null);
      setFeedback("Activity updated.");
      await refreshProfile();
    } catch {
      setError("Network error while updating activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleDeleteActivity(activityId: string) {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities/${activityId}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete activity.");
        return;
      }
      setFeedback("Activity deleted.");
      await refreshProfile();
    } catch {
      setError("Network error while deleting activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleLoadOlder(kind: "activities" | "rsvps") {
    setLoadingMore(true);
    setError(null);
    try {
      const nextActOffset =
        kind === "activities"
          ? activitiesPage.offset + activitiesPage.limit
          : activitiesPage.offset;
      const nextRsvpOffset =
        kind === "rsvps"
          ? rsvpsPage.offset + rsvpsPage.limit
          : rsvpsPage.offset;
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}?activities_offset=${nextActOffset}&rsvps_offset=${nextRsvpOffset}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        setError("Failed to load older history.");
        return;
      }
      const data = (await res.json()) as {
        rsvps: ProfileRsvpItem[];
        rsvps_pagination: OffsetPagination;
        activities: ProfileActivityItem[];
        activities_pagination: OffsetPagination;
      };
      if (kind === "activities") {
        setActivities((prev) => {
          const seen = new Set(prev.map((a) => a.id));
          return [...prev, ...data.activities.filter((a) => !seen.has(a.id))];
        });
        setActivitiesPage(data.activities_pagination);
      } else {
        setRsvps((prev) => {
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...data.rsvps.filter((r) => !seen.has(r.id))];
        });
        setRsvpsPage(data.rsvps_pagination);
      }
    } catch {
      setError("Network error loading older records.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleDeletePerson() {
    if (!canDelete) return;
    setSavingProfile(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setError(data.error ?? "Failed to delete supporter.");
        return;
      }
      router.replace(`/app/${orgSlug}/people`);
      router.refresh();
    } catch {
      setError("Network error while deleting supporter.");
    } finally {
      setSavingProfile(false);
    }
  }

  const timelineItems = useMemo(() => {
    const items: Array<
      | { kind: "activity"; sortKey: string; id: string; activity: ProfileActivityItem }
      | { kind: "rsvp"; sortKey: string; id: string; rsvp: ProfileRsvpItem }
    > = [
      ...activities.map((activity) => ({
        kind: "activity" as const,
        sortKey: `${activity.occurred_on}T23:59:59Z|${activity.created_at}`,
        id: `a:${activity.id}`,
        activity,
      })),
      ...rsvps.map((rsvp) => ({
        kind: "rsvp" as const,
        sortKey: `${rsvp.shift.starts_at}|${rsvp.created_at}`,
        id: `r:${rsvp.id}`,
        rsvp,
      })),
    ];
    return items.sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1));
  }, [activities, rsvps]);

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={`/app/${orgSlug}/people`}
          className="text-sm font-semibold text-[var(--brand-primary)] hover:underline"
        >
          ← Back to People
        </Link>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}
      {feedback ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          {feedback}
        </div>
      ) : null}

      {/* Contact Header */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
                {person.first_name} {person.last_name}
              </h1>
              {portalActivated ? (
                <span className="inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-900 uppercase">
                  Portal Activated
                </span>
              ) : null}
              {engagement.is_lapsed ? (
                <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-950 uppercase">
                  Needs Follow-Up
                </span>
              ) : null}
              {person.reminders_opt_out ? (
                <span className="inline-flex rounded-full border border-neutral-300 bg-neutral-100 px-2.5 py-0.5 text-[10px] font-bold text-neutral-700 uppercase">
                  No reminder emails
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              {person.email}
              {person.phone ? ` · ${person.phone}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canWrite ? (
              <>
                <button
                  type="button"
                  disabled={busyActivity}
                  onClick={handleMarkContactedToday}
                  className="inline-flex min-h-[40px] items-center rounded-xl bg-[var(--brand-accent)] px-4 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
                >
                  Mark Contacted Today
                </button>
                <button
                  type="button"
                  onClick={() => setEditingContact((v) => !v)}
                  className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {editingContact ? "Cancel Edit" : "Edit Contact"}
                </button>
              </>
            ) : null}
            {canDelete ? (
              confirmDeletePerson ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={handleDeletePerson}
                    className="min-h-[40px] rounded-xl bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-800"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePerson(false)}
                    className="min-h-[40px] rounded-xl border border-[var(--brand-border)] px-3 text-xs font-medium text-[var(--brand-ink)]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeletePerson(true)}
                  className="min-h-[40px] rounded-xl border border-red-200 bg-red-50 px-3.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                >
                  Delete
                </button>
              )
            ) : null}
          </div>
        </div>

        <dl className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3">
            <dt className="text-xs font-medium text-[var(--brand-muted)]">
              Last Contacted
            </dt>
            <dd className="mt-1 text-sm font-bold text-[var(--brand-ink)]">
              {engagement.last_contacted_on ?? "Never"}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3">
            <dt className="text-xs font-medium text-[var(--brand-muted)]">
              Last Engaged
            </dt>
            <dd className="mt-1 text-sm font-bold text-[var(--brand-ink)]">
              {engagement.last_engaged_on}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3">
            <dt className="text-xs font-medium text-[var(--brand-muted)]">
              Status
            </dt>
            <dd className="mt-1 text-sm font-bold text-[var(--brand-ink)]">
              {engagement.has_upcoming_confirmed_rsvp
                ? "Upcoming Shift Confirmed"
                : engagement.is_lapsed
                  ? `Lapsed (${engagement.lapsed_days}d+)`
                  : "Active"}
            </dd>
          </div>
        </dl>

        {editingContact && canWrite ? (
          <form
            onSubmit={savePersonDetails}
            className="mt-5 grid gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:grid-cols-3"
          >
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                First Name
              </label>
              <input
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Last Name
              </label>
              <input
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Phone (E.164 optional)
              </label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+12025550123"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div className="sm:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[40px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save Contact Info"}
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Internal Staff Notes */}
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            Internal Staff Notes
          </h2>
          <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
            Visible only to staff. Never shown in the supporter portal.
          </p>
          <textarea
            rows={5}
            maxLength={4000}
            disabled={!canWrite || isSuspended}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Add context from conversations, availability, or neighborhood ties..."
            className="mt-3 w-full rounded-xl border border-[var(--brand-border)] px-3.5 py-2.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
          />
          {canWrite ? (
            <div className="mt-3 flex items-center justify-between">
              <span className="text-xs text-[var(--brand-muted)]">
                {notes.length}/4000
              </span>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => void savePersonDetails()}
                className="min-h-[38px] rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save Notes"}
              </button>
            </div>
          ) : null}
        </section>

        {/* Log Activity */}
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            + Log Activity
          </h2>

          {needsFinancialMfaStepUp ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
              <span>
                Verify 2FA to view or log <strong>donation pledges</strong>.
              </span>
              <Link
                href={mfaStepUpHref}
                className="rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
              >
                Verify 2FA
              </Link>
            </div>
          ) : null}

          {canWrite ? (
            <form onSubmit={handleLogActivity} className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Type
                  </label>
                  <select
                    value={actType}
                    onChange={(e) => setActType(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="outreach_touch">Outreach Touch</option>
                    <option value="yard_sign">Yard Sign</option>
                    <option value="house_party">House Party</option>
                    <option value="endorsement">Endorsement</option>
                    <option value="custom">Custom</option>
                    {canAccessFinancials ? (
                      <option value="donation_pledge">Donation Pledge</option>
                    ) : null}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Status
                  </label>
                  <select
                    value={actStatus}
                    onChange={(e) =>
                      setActStatus(
                        e.target.value as "completed" | "planned" | "cancelled",
                      )
                    }
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="completed">Completed</option>
                    <option value="planned">Planned</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Date
                  </label>
                  <input
                    type="date"
                    required
                    value={actDate}
                    onChange={(e) => setActDate(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Visibility
                  </label>
                  <select
                    value={actVisibility}
                    onChange={(e) =>
                      setActVisibility(
                        e.target.value as "staff_only" | "supporter_visible",
                      )
                    }
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="staff_only">Staff Only</option>
                    <option value="supporter_visible">Supporter Visible</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Title
                </label>
                <input
                  required
                  maxLength={160}
                  value={actTitle}
                  onChange={(e) => setActTitle(e.target.value)}
                  placeholder="e.g. Delivered yard sign to porch"
                  className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                />
              </div>

              {actType === "donation_pledge" && canAccessFinancials ? (
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Pledge Amount ($)
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={actAmountDollars}
                    onChange={(e) => setActAmountDollars(e.target.value)}
                    placeholder="250.00"
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                  />
                </div>
              ) : null}

              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Activity Notes (staff only)
                </label>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={actNotes}
                  onChange={(e) => setActNotes(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busyActivity}
                className="min-h-[42px] w-full rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {busyActivity ? "Logging..." : "Log Activity"}
              </button>
            </form>
          ) : (
            <p className="mt-3 text-sm text-[var(--brand-muted)]">
              Activity logging is disabled in read-only mode.
            </p>
          )}
        </section>
      </div>

      {/* Unified Timeline */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[var(--brand-ink)]">
            Unified Timeline
          </h2>
          <p className="text-xs text-[var(--brand-muted)]">
            {activitiesPage.total_count} activities · {rsvpsPage.total_count}{" "}
            shift RSVPs
          </p>
        </div>

        {timelineItems.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-8 text-center text-sm text-[var(--brand-muted)]">
            No shifts or activities recorded yet.
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {timelineItems.map((item) => {
              if (item.kind === "rsvp") {
                const { rsvp } = item;
                return (
                  <li key={item.id} className="py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-primary)] uppercase">
                            Shift RSVP
                          </span>
                          <span className="text-sm font-semibold text-[var(--brand-ink)]">
                            {rsvp.event.title}
                          </span>
                          <span className="rounded-full bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-muted)] uppercase">
                            {rsvp.status}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--brand-muted)]">
                          {formatShiftTimeRange(
                            rsvp.shift.starts_at,
                            rsvp.shift.ends_at,
                            orgTimezone,
                          )}
                        </p>
                      </div>
                      <Link
                        href={`/app/${orgSlug}/events/${rsvp.event_id}`}
                        className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                      >
                        View Event →
                      </Link>
                    </div>
                  </li>
                );
              }

              const { activity: act } = item;
              const isEditing = editingActivityId === act.id;
              return (
                <li key={item.id} className="py-4">
                  {isEditing ? (
                    <div className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                      <p className="text-xs font-bold text-[var(--brand-ink)]">
                        Editing {ACTIVITY_LABELS[act.activity_type] ?? act.activity_type}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <input
                          type="date"
                          value={editActDate}
                          onChange={(e) => setEditActDate(e.target.value)}
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        />
                        <select
                          value={editActStatus}
                          onChange={(e) =>
                            setEditActStatus(
                              e.target.value as
                                | "completed"
                                | "planned"
                                | "cancelled",
                            )
                          }
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        >
                          <option value="completed">Completed</option>
                          <option value="planned">Planned</option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                        <select
                          value={editActVisibility}
                          onChange={(e) =>
                            setEditActVisibility(
                              e.target.value as
                                | "staff_only"
                                | "supporter_visible",
                            )
                          }
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        >
                          <option value="staff_only">Staff Only</option>
                          <option value="supporter_visible">
                            Supporter Visible
                          </option>
                        </select>
                      </div>
                      <input
                        value={editActTitle}
                        onChange={(e) => setEditActTitle(e.target.value)}
                        maxLength={160}
                        className="min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                      />
                      {act.activity_type === "donation_pledge" ? (
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={editActAmountDollars}
                          onChange={(e) =>
                            setEditActAmountDollars(e.target.value)
                          }
                          className="min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                        />
                      ) : null}
                      <textarea
                        rows={2}
                        maxLength={2000}
                        value={editActNotes}
                        onChange={(e) => setEditActNotes(e.target.value)}
                        className="w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyActivity}
                          onClick={() => void saveEditedActivity(act)}
                          className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingActivityId(null)}
                          className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--brand-ink)] uppercase">
                            {ACTIVITY_LABELS[act.activity_type] ??
                              act.activity_type}
                          </span>
                          <span className="text-sm font-semibold text-[var(--brand-ink)]">
                            {act.title}
                          </span>
                          {act.amount_cents !== null ? (
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900">
                              {formatCurrency(act.amount_cents)}
                            </span>
                          ) : null}
                          <span className="rounded-full bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-muted)] uppercase">
                            {act.status}
                          </span>
                          <span className="rounded-full border border-[var(--brand-border)] px-2 py-0.5 text-[10px] font-medium text-[var(--brand-muted)]">
                            {act.visibility === "supporter_visible"
                              ? "Supporter Visible"
                              : "Staff Only"}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--brand-muted)]">
                          {act.occurred_on}
                        </p>
                        {act.notes ? (
                          <p className="mt-1.5 text-xs text-[var(--brand-ink)]">
                            {act.notes}
                          </p>
                        ) : null}
                      </div>
                      {canWrite ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEditActivity(act)}
                            className="min-h-[32px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-medium hover:bg-[var(--brand-surface)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={busyActivity}
                            onClick={() => void handleDeleteActivity(act.id)}
                            className="min-h-[32px] rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
                          >
                            Delete
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {activitiesPage.has_more || rsvpsPage.has_more ? (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--brand-border)] pt-4">
            {activitiesPage.has_more ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadOlder("activities")}
                className="min-h-[38px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load older activities"}
              </button>
            ) : null}
            {rsvpsPage.has_more ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadOlder("rsvps")}
                className="min-h-[38px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load older shifts"}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
