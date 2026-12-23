"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import {
  formatPhoneDisplay,
  formatTimezoneLabel,
  pluralize,
} from "@/lib/ui/format";
import { todayInTimeZone } from "@/lib/win-plan";

export interface RosterShiftItem {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: "active" | "cancelled";
}

export interface RosterRsvpItem {
  id: string;
  shift_id: string;
  person_id: string;
  status: "confirmed" | "cancelled" | "attended" | "no_show";
  created_at: string;
  updated_at: string;
  person: {
    id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    reminders_opt_out: boolean;
  };
}

interface EventCheckInRosterProps {
  orgSlug: string;
  orgTimezone: string;
  eventId: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin?: boolean;
  eventStatus: "draft" | "published" | "cancelled";
  shifts: RosterShiftItem[];
  initialRsvps: RosterRsvpItem[];
}

function formatShiftTime(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

const STATUS_BADGE_CLASSES: Record<RosterRsvpItem["status"], string> = {
  attended: "bg-emerald-100 text-emerald-900 border-emerald-300",
  confirmed:
    "bg-[var(--brand-surface)] text-[var(--brand-primary)] border-[var(--brand-border)]",
  no_show: "bg-amber-100 text-amber-950 border-amber-300",
  cancelled: "bg-neutral-100 text-neutral-600 border-neutral-300",
};

const STATUS_LABELS: Record<RosterRsvpItem["status"], string> = {
  attended: "Attended",
  confirmed: "Confirmed",
  no_show: "No-Show",
  cancelled: "Canceled",
};

export function EventCheckInRoster({
  orgSlug,
  orgTimezone,
  eventId,
  isSuspended,
  isReadOnlyPlatformAdmin = false,
  eventStatus,
  shifts,
  initialRsvps,
}: EventCheckInRosterProps) {
  const [rsvps, setRsvps] = useState<RosterRsvpItem[]>(initialRsvps);
  const [selectedShiftId, setSelectedShiftId] = useState<string>(
    () => shifts.find((s) => s.status === "active")?.id ?? shifts[0]?.id ?? "",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [showWalkInForm, setShowWalkInForm] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmBulkNoShow, setConfirmBulkNoShow] = useState(false);

  const [walkInFirst, setWalkInFirst] = useState("");
  const [walkInLast, setWalkInLast] = useState("");
  const [walkInEmail, setWalkInEmail] = useState("");
  const [walkInPhone, setWalkInPhone] = useState("");

  const activeShift = useMemo(
    () => shifts.find((s) => s.id === selectedShiftId) ?? null,
    [shifts, selectedShiftId],
  );

  const shiftRsvps = useMemo(
    () => rsvps.filter((r) => r.shift_id === selectedShiftId),
    [rsvps, selectedShiftId],
  );

  const counts = useMemo(() => {
    let attended = 0;
    let confirmed = 0;
    let noShow = 0;
    let cancelled = 0;
    for (const r of shiftRsvps) {
      if (r.status === "attended") attended += 1;
      else if (r.status === "confirmed") confirmed += 1;
      else if (r.status === "no_show") noShow += 1;
      else cancelled += 1;
    }
    const taken = attended + confirmed + noShow;
    const progressPct = taken > 0 ? Math.round((attended / taken) * 100) : 0;
    return { attended, confirmed, noShow, cancelled, taken, progressPct };
  }, [shiftRsvps]);

  const filteredRsvps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = shiftRsvps.slice().sort((a, b) => {
      const nameA = `${a.person.last_name} ${a.person.first_name}`.toLowerCase();
      const nameB = `${b.person.last_name} ${b.person.first_name}`.toLowerCase();
      return nameA.localeCompare(nameB);
    });
    if (!q) {
      return list;
    }
    return list.filter((r) => {
      const fullName =
        `${r.person.first_name} ${r.person.last_name}`.toLowerCase();
      return (
        fullName.includes(q) ||
        r.person.email.toLowerCase().includes(q) ||
        (r.person.phone ?? "").toLowerCase().includes(q)
      );
    });
  }, [shiftRsvps, searchQuery]);

  const mutationsDisabled =
    isSuspended ||
    isReadOnlyPlatformAdmin ||
    eventStatus === "cancelled" ||
    !activeShift ||
    activeShift.status !== "active";

  async function reloadRoster() {
    const res = await fetch(`/api/orgs/${orgSlug}/events/${eventId}/roster`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { rsvps: RosterRsvpItem[] };
      setRsvps(data.rsvps);
    }
  }

  async function handleSetStatus(
    rsvpId: string,
    nextStatus: "attended" | "no_show" | "confirmed",
  ) {
    if (mutationsDisabled) {
      return;
    }
    setBusyKey(`rsvp:${rsvpId}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/rsvps/${rsvpId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        rsvp?: { status: RosterRsvpItem["status"]; updated_at: string };
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update attendance.");
        return;
      }
      setRsvps((prev) =>
        prev.map((row) =>
          row.id === rsvpId
            ? {
                ...row,
                status: data.rsvp?.status ?? nextStatus,
                updated_at: data.rsvp?.updated_at ?? new Date().toISOString(),
              }
            : row,
        ),
      );
    } catch {
      setError("Network error while updating attendance.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBulkNoShow() {
    if (mutationsDisabled || !activeShift || counts.confirmed === 0) {
      return;
    }
    setBusyKey("bulk_no_show");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShift.id}/bulk-no-show`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        error?: string;
        updated_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to mark remaining RSVPs as no-show.");
        return;
      }
      setConfirmBulkNoShow(false);
      await reloadRoster();
      const updated = data.updated_count ?? 0;
      setFeedback(
        `Marked ${updated} remaining confirmed ${pluralize(updated, "RSVP")} as no-show.`,
      );
    } catch {
      setError("Network error during bulk no-show.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleWalkIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (mutationsDisabled || !activeShift) {
      return;
    }
    setBusyKey("walk_in");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShift.id}/walk-in`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: walkInFirst,
            last_name: walkInLast,
            email: walkInEmail,
            phone: walkInPhone.trim() || null,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        rsvp?: { was_existing_rsvp: boolean };
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to record walk-in.");
        return;
      }
      setWalkInFirst("");
      setWalkInLast("");
      setWalkInEmail("");
      setWalkInPhone("");
      setShowWalkInForm(false);
      await reloadRoster();
      setFeedback(
        data.rsvp?.was_existing_rsvp
          ? "Existing RSVP updated to attended."
          : "Walk-in recorded and checked in.",
      );
    } catch {
      setError("Network error while recording walk-in.");
    } finally {
      setBusyKey(null);
    }
  }

  if (shifts.length === 0) {
    return (
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center shadow-sm">
        <p className="text-base font-bold text-[var(--brand-ink)]">
          No shifts added yet
        </p>
        <p className="mt-1.5 text-sm text-[var(--brand-muted)]">
          Switch to <strong>Edit Event &amp; Shifts</strong> to create your
          first shift.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[var(--brand-ink)]">
              Check-In &amp; Shift Roster
            </h2>
            <p className="text-xs text-[var(--brand-muted)]">
              {formatTimezoneLabel(orgTimezone)} · Tap a shift to check
              volunteers in.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {activeShift ? (
              <>
                <Link
                  href={`/app/${orgSlug}/field-log?eventId=${encodeURIComponent(eventId)}&shiftId=${encodeURIComponent(activeShift.id)}&date=${encodeURIComponent(todayInTimeZone(orgTimezone, new Date(activeShift.starts_at)))}&volunteers=${counts.attended}`}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-accent)]/40 bg-emerald-50 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-100"
                >
                  Log field results for this shift
                </Link>
                <a
                  href={`/api/orgs/${orgSlug}/events/${eventId}/export.csv?shiftId=${encodeURIComponent(activeShift.id)}`}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Export Shift CSV
                </a>
              </>
            ) : null}
            <a
              href={`/api/orgs/${orgSlug}/events/${eventId}/export.csv`}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Export Event CSV
            </a>
          </div>
        </div>

        <div
          className="mt-4 flex flex-wrap gap-2"
          role="tablist"
          aria-label="Shifts"
        >
          {shifts.map((shift) => {
            const selected = shift.id === selectedShiftId;
            return (
              <button
                key={shift.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setSelectedShiftId(shift.id);
                  setConfirmBulkNoShow(false);
                  setError(null);
                  setFeedback(null);
                }}
                className={`min-h-[48px] rounded-xl border px-4 py-2 text-left text-sm transition-colors ${
                  selected
                    ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                    : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                }`}
              >
                <div>{formatShiftTime(shift.starts_at, orgTimezone)}</div>
                <div
                  className={`text-xs ${
                    selected ? "text-white/85" : "text-[var(--brand-muted)]"
                  }`}
                >
                  {shift.status === "cancelled" ? "Canceled" : "Active"}
                  {shift.capacity !== null
                    ? ` · Cap ${shift.capacity}`
                    : " · Unlimited"}
                </div>
              </button>
            );
          })}
        </div>

        {activeShift ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-semibold text-[var(--brand-ink)]">
                  Live Check-In Progress
                </span>
                <span className="font-mono text-xs font-bold text-[var(--brand-accent)]">
                  {counts.attended} of {counts.taken} checked in (
                  {counts.progressPct}%)
                </span>
              </div>
              <div
                className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-white ring-1 ring-[var(--brand-border)]"
                role="progressbar"
                aria-valuenow={counts.progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-full bg-[var(--brand-accent)] transition-all duration-300"
                  style={{ width: `${counts.progressPct}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5">
                <p className="text-xs font-semibold text-emerald-900">
                  Attended
                </p>
                <p className="mt-0.5 text-2xl font-bold text-emerald-950">
                  {counts.attended}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] p-3.5">
                <p className="text-xs font-semibold text-[var(--brand-muted)]">
                  Confirmed
                </p>
                <p className="mt-0.5 text-2xl font-bold text-[var(--brand-primary)]">
                  {counts.confirmed}
                </p>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
                <p className="text-xs font-semibold text-amber-900">No-Show</p>
                <p className="mt-0.5 text-2xl font-bold text-amber-950">
                  {counts.noShow}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3.5">
                <p className="text-xs font-semibold text-[var(--brand-muted)]">
                  Taken / Cap
                </p>
                <p className="mt-0.5 text-2xl font-bold text-[var(--brand-ink)]">
                  {counts.taken} / {activeShift.capacity ?? "∞"}
                </p>
              </div>
            </div>
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            {error}
          </div>
        ) : null}
        {feedback ? (
          <div
            role="status"
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            {feedback}
          </div>
        ) : null}

        <div className="sticky top-[68px] z-10 mt-5 flex flex-col gap-3 border-y border-[var(--brand-border)] bg-white/95 py-3 backdrop-blur sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <label htmlFor="roster-search" className="sr-only">
              Search roster
            </label>
            <input
              id="roster-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, email, or phone..."
              className="min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] pr-10 pl-4 text-base text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-sm font-bold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
              >
                ×
              </button>
            ) : null}
          </div>

          <button
            type="button"
            disabled={mutationsDisabled}
            onClick={() => setShowWalkInForm((prev) => !prev)}
            className="min-h-[48px] shrink-0 rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
          >
            {showWalkInForm ? "Close Walk-In" : "+ Add Walk-In"}
          </button>

          {!confirmBulkNoShow ? (
            <button
              type="button"
              disabled={
                mutationsDisabled ||
                counts.confirmed === 0 ||
                busyKey === "bulk_no_show"
              }
              onClick={() => setConfirmBulkNoShow(true)}
              className="min-h-[48px] shrink-0 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
            >
              Mark Remaining No-Show ({counts.confirmed})
            </button>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={busyKey === "bulk_no_show"}
                onClick={handleBulkNoShow}
                className="min-h-[48px] rounded-xl bg-amber-700 px-4 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
              >
                Confirm No-Show ({counts.confirmed})
              </button>
              <button
                type="button"
                onClick={() => setConfirmBulkNoShow(false)}
                className="min-h-[48px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)]"
              >
                Keep Confirmed
              </button>
            </div>
          )}
        </div>

        {/* Inline Walk-In Form right above the roster */}
        {showWalkInForm ? (
          <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--brand-primary)]/30 bg-[var(--brand-canvas)]">
            <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-5 py-3.5">
              <h3 className="text-sm font-bold text-[var(--brand-ink)]">
                Add Walk-In Volunteer
              </h3>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                Walk-ins bypass shift capacity and are immediately marked
                attended.
              </p>
            </div>

            <form
              onSubmit={handleWalkIn}
              className="grid grid-cols-1 gap-3.5 p-5 sm:grid-cols-2"
            >
              <div>
                <label
                  htmlFor="walkin-first-name"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  First Name *
                </label>
                <input
                  id="walkin-first-name"
                  type="text"
                  required
                  disabled={mutationsDisabled}
                  value={walkInFirst}
                  onChange={(e) => setWalkInFirst(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-base focus:border-[var(--brand-primary)] focus:outline-none disabled:opacity-50"
                />
              </div>
              <div>
                <label
                  htmlFor="walkin-last-name"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Last Name *
                </label>
                <input
                  id="walkin-last-name"
                  type="text"
                  required
                  disabled={mutationsDisabled}
                  value={walkInLast}
                  onChange={(e) => setWalkInLast(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-base focus:border-[var(--brand-primary)] focus:outline-none disabled:opacity-50"
                />
              </div>
              <div>
                <label
                  htmlFor="walkin-email"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Email *
                </label>
                <input
                  id="walkin-email"
                  type="email"
                  required
                  disabled={mutationsDisabled}
                  value={walkInEmail}
                  onChange={(e) => setWalkInEmail(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-base focus:border-[var(--brand-primary)] focus:outline-none disabled:opacity-50"
                />
              </div>
              <div>
                <label
                  htmlFor="walkin-phone"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Phone{" "}
                  <span className="font-normal text-[var(--brand-muted)]">
                    (optional, e.g. +12025550123)
                  </span>
                </label>
                <input
                  id="walkin-phone"
                  type="tel"
                  disabled={mutationsDisabled}
                  value={walkInPhone}
                  onChange={(e) => setWalkInPhone(e.target.value)}
                  placeholder="+12025550123"
                  className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-base focus:border-[var(--brand-primary)] focus:outline-none disabled:opacity-50"
                />
              </div>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <button
                  type="submit"
                  disabled={mutationsDisabled || busyKey === "walk_in"}
                  className="min-h-[48px] rounded-xl bg-[var(--brand-accent)] px-6 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-92 disabled:opacity-50"
                >
                  {busyKey === "walk_in"
                    ? "Checking In..."
                    : "Record Walk-In & Mark Attended"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowWalkInForm(false)}
                  className="min-h-[48px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        ) : null}

        <ul className="mt-4 space-y-3">
          {filteredRsvps.length === 0 ? (
            <li className="rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-8 text-center text-sm text-[var(--brand-muted)]">
              {shiftRsvps.length === 0
                ? "No RSVPs on this shift yet. Tap “+ Add Walk-In” above to check in a walk-in volunteer."
                : "No volunteers match your search."}
            </li>
          ) : (
            filteredRsvps.map((rsvp) => {
              const isBusy = busyKey === `rsvp:${rsvp.id}`;
              const isCancelled = rsvp.status === "cancelled";
              return (
                <li
                  key={rsvp.id}
                  className="flex flex-col gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:border-[var(--brand-primary)]/40 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-base font-semibold text-[var(--brand-ink)]">
                        {rsvp.person.first_name} {rsvp.person.last_name}
                      </p>
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE_CLASSES[rsvp.status]}`}
                      >
                        {STATUS_LABELS[rsvp.status]}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-sm text-[var(--brand-muted)]">
                      {rsvp.person.email}
                      {rsvp.person.phone
                        ? ` · ${formatPhoneDisplay(rsvp.person.phone)}`
                        : ""}
                    </p>
                  </div>

                  {!isCancelled ? (
                    <div className="grid grid-cols-3 gap-2 sm:flex sm:shrink-0">
                      <button
                        type="button"
                        disabled={
                          mutationsDisabled ||
                          isBusy ||
                          rsvp.status === "attended"
                        }
                        onClick={() => handleSetStatus(rsvp.id, "attended")}
                        className={`min-h-[48px] rounded-full px-4 text-sm font-semibold transition-colors disabled:opacity-55 ${
                          rsvp.status === "attended"
                            ? "bg-emerald-700 text-white shadow-sm"
                            : "border border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-50"
                        }`}
                      >
                        Attended
                      </button>
                      <button
                        type="button"
                        disabled={
                          mutationsDisabled ||
                          isBusy ||
                          rsvp.status === "no_show"
                        }
                        onClick={() => handleSetStatus(rsvp.id, "no_show")}
                        className={`min-h-[48px] rounded-full px-4 text-sm font-semibold transition-colors disabled:opacity-55 ${
                          rsvp.status === "no_show"
                            ? "bg-amber-700 text-white shadow-sm"
                            : "border border-amber-300 bg-white text-amber-950 hover:bg-amber-50"
                        }`}
                      >
                        No-Show
                      </button>
                      <button
                        type="button"
                        disabled={
                          mutationsDisabled ||
                          isBusy ||
                          rsvp.status === "confirmed"
                        }
                        onClick={() => handleSetStatus(rsvp.id, "confirmed")}
                        className={`min-h-[48px] rounded-full px-4 text-sm font-semibold transition-colors disabled:opacity-55 ${
                          rsvp.status === "confirmed"
                            ? "bg-[var(--brand-primary)] text-white shadow-sm"
                            : "border border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                        }`}
                      >
                        Reset
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs font-medium text-[var(--brand-muted)]">
                      Canceled RSVP (read-only)
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>
      </section>
    </div>
  );
}
