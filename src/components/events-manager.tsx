"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import { preventEnterSubmitOnSelect } from "@/lib/calling/script-utils";
import {
  formatEventStatusLabel,
  formatEventTypeLabel,
  formatEventVisibilityLabel,
  formatLocationTypeLabel,
  formatShiftTimeRange,
  formatTimezoneLabel,
  nextSensibleDaytimeShift,
  pluralize,
} from "@/lib/ui/format";

export interface EventListShift {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  sequence: number;
}

export interface EventListItem {
  id: string;
  title: string;
  event_type: string;
  location_type: "in_person" | "virtual" | "hybrid";
  address_text: string | null;
  address_public: boolean;
  join_url: string | null;
  visibility: "public" | "unlisted";
  status: "draft" | "published" | "cancelled";
  host_name: string | null;
  shifts: EventListShift[];
}

interface EventsManagerProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin?: boolean;
  initialEvents: EventListItem[];
}

interface DraftShiftRow {
  starts_at: string;
  ends_at: string;
  capacity: string;
}

type EventStatusFilter = "all" | "upcoming" | "past" | "cancelled";

const EVENTS_PAGE_SIZE = 20;

function defaultShiftTimes(): DraftShiftRow {
  const slot = nextSensibleDaytimeShift();
  return {
    starts_at: slot.starts_at,
    ends_at: slot.ends_at,
    capacity: "15",
  };
}

function getEventPrimaryShift(
  ev: EventListItem,
  nowMs: number,
): { shift: EventListShift | null; hasUpcoming: boolean } {
  const sorted = [...ev.shifts].sort((a, b) =>
    a.starts_at.localeCompare(b.starts_at),
  );
  const upcomingActive = sorted.find(
    (s) => s.status === "active" && new Date(s.ends_at).getTime() >= nowMs,
  );
  if (upcomingActive) {
    return { shift: upcomingActive, hasUpcoming: true };
  }
  const latest = sorted[sorted.length - 1] ?? null;
  return { shift: latest, hasUpcoming: false };
}

export function EventsManager({
  orgSlug,
  orgTimezone,
  isSuspended,
  isReadOnlyPlatformAdmin = false,
  initialEvents,
}: EventsManagerProps) {
  const isReadOnly = isSuspended || isReadOnlyPlatformAdmin;
  const [events, setEvents] = useState<EventListItem[]>(initialEvents);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showSeriesForm, setShowSeriesForm] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<EventStatusFilter>("all");
  const [visibleCount, setVisibleCount] = useState(EVENTS_PAGE_SIZE);

  // Recurring series draft state
  const [seriesRequestId, setSeriesRequestId] = useState(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-series`,
  );
  const [seriesTitle, setSeriesTitle] = useState("");
  const [seriesDescription, setSeriesDescription] = useState("");
  const [seriesEventType, setSeriesEventType] = useState("canvass");
  const [seriesLocationType, setSeriesLocationType] = useState<
    "in_person" | "virtual" | "hybrid"
  >("in_person");
  const [seriesAddressText, setSeriesAddressText] = useState("");
  const [seriesAddressPublic, setSeriesAddressPublic] = useState(true);
  const [seriesJoinUrl, setSeriesJoinUrl] = useState("");
  const [seriesVisibility, setSeriesVisibility] = useState<
    "public" | "unlisted"
  >("public");
  const [seriesStatus, setSeriesStatus] = useState<"draft" | "published">(
    "published",
  );
  const [seriesHostName, setSeriesHostName] = useState("");
  const [seriesRule, setSeriesRule] = useState<
    "weekly" | "biweekly" | "monthly"
  >("weekly");
  const [seriesCount, setSeriesCount] = useState(4);
  const [seriesAnchorDate, setSeriesAnchorDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const [seriesStartTime, setSeriesStartTime] = useState("10:00");
  const [seriesDurationMinutes, setSeriesDurationMinutes] = useState(120);
  const [seriesCapacity, setSeriesCapacity] = useState("20");
  const [seriesWaitlistEnabled, setSeriesWaitlistEnabled] = useState(true);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [eventType, setEventType] = useState("canvass");
  const [locationType, setLocationType] = useState<
    "in_person" | "virtual" | "hybrid"
  >("in_person");
  const [addressText, setAddressText] = useState("");
  const [addressPublic, setAddressPublic] = useState(true);
  const [joinUrl, setJoinUrl] = useState("");
  const [visibility, setVisibility] = useState<"public" | "unlisted">("public");
  const [status, setStatus] = useState<"draft" | "published">("draft");
  const [hostName, setHostName] = useState("");
  const [shiftRows, setShiftRows] = useState<DraftShiftRow[]>([
    defaultShiftTimes(),
  ]);

  const [nowMs] = useState(() => Date.now());

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      const { hasUpcoming } = getEventPrimaryShift(ev, nowMs);
      if (statusFilter === "cancelled" && ev.status !== "cancelled") {
        return false;
      }
      if (
        statusFilter === "upcoming" &&
        (ev.status === "cancelled" || (ev.shifts.length > 0 && !hasUpcoming))
      ) {
        return false;
      }
      if (
        statusFilter === "past" &&
        (ev.status === "cancelled" || hasUpcoming || ev.shifts.length === 0)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) ||
        formatEventTypeLabel(ev.event_type).toLowerCase().includes(q) ||
        (ev.host_name ?? "").toLowerCase().includes(q)
      );
    });
  }, [events, searchQuery, statusFilter, nowMs]);

  const displayedEvents = filteredEvents.slice(0, visibleCount);
  const hasMoreEvents = filteredEvents.length > visibleCount;

  async function reloadEvents() {
    const res = await fetch(`/api/orgs/${orgSlug}/events`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { events: EventListItem[] };
      setEvents(data.events);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReadOnly) {
      return;
    }
    setBusyId("create");
    setError(null);
    setFeedback(null);

    try {
      const payload = {
        title,
        description,
        event_type: eventType,
        location_type: locationType,
        address_text: addressText || null,
        address_public: addressPublic,
        join_url: joinUrl || null,
        visibility,
        status,
        host_name: hostName || null,
        shifts: shiftRows.map((row) => ({
          starts_at: new Date(row.starts_at).toISOString(),
          ends_at: new Date(row.ends_at).toISOString(),
          capacity: row.capacity.trim() ? Number(row.capacity) : null,
        })),
      };

      const res = await fetch(`/api/orgs/${orgSlug}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to create event.");
        return;
      }

      setTitle("");
      setDescription("");
      setAddressText("");
      setJoinUrl("");
      setHostName("");
      setShiftRows([defaultShiftTimes()]);
      setShowCreateForm(false);
      setFeedback("Event created.");
      await reloadEvents();
    } catch {
      setError("Network error while creating event.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateSeries(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReadOnly) {
      return;
    }
    setBusyId("create_series");
    setError(null);
    setFeedback(null);

    try {
      const cap = seriesCapacity.trim() ? Number(seriesCapacity) : null;
      const payload = {
        client_request_id: seriesRequestId,
        title: seriesTitle,
        description: seriesDescription,
        event_type: seriesEventType,
        location_type: seriesLocationType,
        address_text: seriesAddressText || null,
        address_public: seriesAddressPublic,
        join_url: seriesJoinUrl || null,
        visibility: seriesVisibility,
        status: seriesStatus,
        host_name: seriesHostName || null,
        recurrence_rule: seriesRule,
        occurrence_count: Number(seriesCount),
        anchor_local_date: seriesAnchorDate,
        local_start_time: seriesStartTime,
        duration_minutes: Number(seriesDurationMinutes),
        timezone: orgTimezone,
        shift_template: [
          {
            offset_minutes: 0,
            duration_minutes: Number(seriesDurationMinutes),
            capacity: cap,
            waitlist_enabled: seriesWaitlistEnabled,
          },
        ],
      };

      const res = await fetch(`/api/orgs/${orgSlug}/event-series`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        occurrence_count?: number;
        replayed?: boolean;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to create recurring series.");
        return;
      }

      setSeriesTitle("");
      setSeriesDescription("");
      setSeriesAddressText("");
      setSeriesJoinUrl("");
      setSeriesHostName("");
      setSeriesRequestId(crypto.randomUUID());
      setShowSeriesForm(false);
      setFeedback(
        `Recurring series created (${pluralize(data.occurrence_count ?? seriesCount, "event")}).`,
      );
      await reloadEvents();
    } catch {
      setError("Network error while creating recurring series.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDuplicate(eventId: string, dayOffset = 7) {
    if (isReadOnly) {
      return;
    }
    setBusyId(`dup:${eventId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/duplicate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ day_offset: dayOffset }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to duplicate event.");
        return;
      }
      setFeedback(`Event duplicated as a draft (+${dayOffset} days).`);
      await reloadEvents();
    } catch {
      setError("Network error while duplicating event.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancel(eventId: string) {
    if (isReadOnly) {
      return;
    }
    setBusyId(`cancel:${eventId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/events/${eventId}/cancel`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel event.");
        return;
      }
      setFeedback("Event canceled.");
      await reloadEvents();
    } catch {
      setError("Network error while canceling event.");
    } finally {
      setBusyId(null);
    }
  }

  const needsAddress = locationType === "in_person" || locationType === "hybrid";
  const needsJoinUrl = locationType === "virtual" || locationType === "hybrid";

  const statusTabs: Array<{ key: EventStatusFilter; label: string }> = [
    { key: "all", label: "All" },
    { key: "upcoming", label: "Upcoming" },
    { key: "past", label: "Past" },
    { key: "cancelled", label: "Canceled" },
  ];

  return (
    <div className="space-y-6">
      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-xl border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      {/* Top Toolbar (List-first) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-1"
            role="tablist"
            aria-label="Filter events by status"
          >
            {statusTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.key}
                onClick={() => {
                  setStatusFilter(tab.key);
                  setVisibleCount(EVENTS_PAGE_SIZE);
                }}
                className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  statusFilter === tab.key
                    ? "bg-[var(--brand-primary)] text-white"
                    : "text-[var(--brand-ink)] hover:bg-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="min-w-[200px] flex-1 sm:w-64">
            <label htmlFor="events-search" className="sr-only">
              Search events
            </label>
            <input
              id="events-search"
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleCount(EVENTS_PAGE_SIZE);
              }}
              placeholder="Search events..."
              className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {!isReadOnlyPlatformAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isReadOnly}
              onClick={() => {
                setShowSeriesForm((prev) => !prev);
                setShowCreateForm(false);
              }}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-border)]/40 disabled:opacity-50"
            >
              {showSeriesForm ? "Close Series Form" : "+ Recurring Series"}
            </button>
            <button
              type="button"
              disabled={isReadOnly}
              onClick={() => {
                setShowCreateForm((prev) => !prev);
                setShowSeriesForm(false);
              }}
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
            >
              {showCreateForm ? "Close Form" : "+ New Event"}
            </button>
          </div>
        ) : null}
      </div>

      {/* Collapsible Create Recurring Series Panel */}
      {showSeriesForm && !isReadOnlyPlatformAdmin ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
                Create Recurring Series
              </h2>
              <p className="mt-1 text-xs text-[var(--brand-muted)]">
                Schedules 2 to 26 events in {formatTimezoneLabel(orgTimezone)}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowSeriesForm(false)}
              className="min-h-[44px] rounded-xl border border-[var(--brand-border)] px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Close
            </button>
          </div>

          <form onSubmit={handleCreateSeries} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="series-title"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Series Title
                </label>
                <input
                  id="series-title"
                  required
                  disabled={isSuspended}
                  value={seriesTitle}
                  onChange={(e) => setSeriesTitle(e.target.value)}
                  placeholder="Weekly Phonebank"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div>
                <label
                  htmlFor="series-type"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Event Type
                </label>
                <select
                  id="series-type"
                  disabled={isSuspended}
                  value={seriesEventType}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) => setSeriesEventType(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="canvass">Canvass</option>
                  <option value="phonebank">Phonebank</option>
                  <option value="meeting">Meeting</option>
                  <option value="training">Training</option>
                  <option value="fundraiser">Fundraiser</option>
                  <option value="other">Community Event</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="series-location-type"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Location Type
                </label>
                <select
                  id="series-location-type"
                  disabled={isSuspended}
                  value={seriesLocationType}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) =>
                    setSeriesLocationType(
                      e.target.value as "in_person" | "virtual" | "hybrid",
                    )
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="in_person">In Person</option>
                  <option value="virtual">Virtual</option>
                  <option value="hybrid">Hybrid</option>
                </select>
              </div>

              {seriesLocationType === "in_person" ||
              seriesLocationType === "hybrid" ? (
                <div className="space-y-2 sm:col-span-2">
                  <label
                    htmlFor="series-address"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Street Address
                  </label>
                  <input
                    id="series-address"
                    required
                    disabled={isSuspended}
                    value={seriesAddressText}
                    onChange={(e) => setSeriesAddressText(e.target.value)}
                    placeholder="100 Main St, Maple Valley, OH"
                    className="min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                  <label className="inline-flex items-center gap-2 text-sm text-[var(--brand-muted)]">
                    <input
                      type="checkbox"
                      disabled={isSuspended}
                      checked={seriesAddressPublic}
                      onChange={(e) => setSeriesAddressPublic(e.target.checked)}
                    />
                    Show street address publicly
                  </label>
                </div>
              ) : null}

              {seriesLocationType === "virtual" ||
              seriesLocationType === "hybrid" ? (
                <div className="sm:col-span-2">
                  <label
                    htmlFor="series-join-url"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Virtual Join URL (https:// only, kept private until RSVP)
                  </label>
                  <input
                    id="series-join-url"
                    type="url"
                    required
                    disabled={isSuspended}
                    value={seriesJoinUrl}
                    onChange={(e) => setSeriesJoinUrl(e.target.value)}
                    placeholder="https://meet.example.org/phonebank"
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="series-rule"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Frequency
                </label>
                <select
                  id="series-rule"
                  disabled={isSuspended}
                  value={seriesRule}
                  onChange={(e) =>
                    setSeriesRule(
                      e.target.value as "weekly" | "biweekly" | "monthly",
                    )
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="weekly">Weekly</option>
                  <option value="biweekly">Every 2 weeks</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="series-count"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Occurrences (2–26)
                </label>
                <input
                  id="series-count"
                  type="number"
                  min={2}
                  max={26}
                  required
                  disabled={isSuspended}
                  value={seriesCount}
                  onChange={(e) => setSeriesCount(Number(e.target.value))}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div>
                <label
                  htmlFor="series-date"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  First Date
                </label>
                <input
                  id="series-date"
                  type="date"
                  required
                  disabled={isSuspended}
                  value={seriesAnchorDate}
                  onChange={(e) => setSeriesAnchorDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="series-start-time"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Start Time
                  </label>
                  <input
                    id="series-start-time"
                    type="time"
                    required
                    disabled={isSuspended}
                    value={seriesStartTime}
                    onChange={(e) => setSeriesStartTime(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="series-duration"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Duration (min)
                  </label>
                  <input
                    id="series-duration"
                    type="number"
                    min={15}
                    max={720}
                    required
                    disabled={isSuspended}
                    value={seriesDurationMinutes}
                    onChange={(e) =>
                      setSeriesDurationMinutes(Number(e.target.value))
                    }
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="series-capacity"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Capacity per shift (optional)
                </label>
                <input
                  id="series-capacity"
                  type="number"
                  min={1}
                  disabled={isSuspended}
                  value={seriesCapacity}
                  onChange={(e) => setSeriesCapacity(e.target.value)}
                  placeholder="Unlimited"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2 text-sm text-[var(--brand-ink)]">
                  <input
                    type="checkbox"
                    disabled={isSuspended}
                    checked={seriesWaitlistEnabled}
                    onChange={(e) => setSeriesWaitlistEnabled(e.target.checked)}
                  />
                  Enable waitlist when shifts fill up
                </label>
              </div>

              <div>
                <label
                  htmlFor="series-visibility"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Visibility
                </label>
                <select
                  id="series-visibility"
                  disabled={isSuspended}
                  value={seriesVisibility}
                  onChange={(e) =>
                    setSeriesVisibility(e.target.value as "public" | "unlisted")
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted (link only)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="series-status"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Initial Status
                </label>
                <select
                  id="series-status"
                  disabled={isSuspended}
                  value={seriesStatus}
                  onChange={(e) =>
                    setSeriesStatus(e.target.value as "draft" | "published")
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="published">Published</option>
                  <option value="draft">Draft</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="series-host-name"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Host Name (optional)
                </label>
                <input
                  id="series-host-name"
                  disabled={isSuspended}
                  value={seriesHostName}
                  onChange={(e) => setSeriesHostName(e.target.value)}
                  placeholder="Jordan Rivera"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="series-description"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Description
                </label>
                <textarea
                  id="series-description"
                  rows={2}
                  disabled={isSuspended}
                  value={seriesDescription}
                  onChange={(e) => setSeriesDescription(e.target.value)}
                  placeholder="Join us each week to call voters and grow our team."
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={isSuspended || busyId === "create_series"}
                className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {busyId === "create_series"
                  ? "Creating Series..."
                  : `Create ${seriesCount} Events`}
              </button>
              <button
                type="button"
                onClick={() => setShowSeriesForm(false)}
                className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Collapsible Create Event Panel */}
      {showCreateForm && !isReadOnlyPlatformAdmin ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
                Create Event
              </h2>
              <p className="mt-1 text-xs text-[var(--brand-muted)]">
                Times display in {formatTimezoneLabel(orgTimezone)}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="min-h-[44px] rounded-xl border border-[var(--brand-border)] px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Close
            </button>
          </div>

          <form onSubmit={handleCreate} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="event-title"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Event Title
                </label>
                <input
                  id="event-title"
                  required
                  disabled={isSuspended}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Saturday Precinct Canvass"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div>
                <label
                  htmlFor="event-type"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Event Type
                </label>
                <select
                  id="event-type"
                  disabled={isSuspended}
                  value={eventType}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) => setEventType(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="canvass">Canvass</option>
                  <option value="phonebank">Phonebank</option>
                  <option value="meeting">Meeting</option>
                  <option value="training">Training</option>
                  <option value="fundraiser">Fundraiser</option>
                  <option value="other">Community Event</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="event-location-type"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Location Type
                </label>
                <select
                  id="event-location-type"
                  disabled={isSuspended}
                  value={locationType}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) =>
                    setLocationType(
                      e.target.value as "in_person" | "virtual" | "hybrid",
                    )
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="in_person">In Person</option>
                  <option value="virtual">Virtual</option>
                  <option value="hybrid">Hybrid</option>
                </select>
              </div>

              {needsAddress ? (
                <div className="space-y-2 sm:col-span-2">
                  <label
                    htmlFor="event-address"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Street Address
                  </label>
                  <input
                    id="event-address"
                    required={needsAddress}
                    disabled={isSuspended}
                    value={addressText}
                    onChange={(e) => setAddressText(e.target.value)}
                    placeholder="100 Main St, Maple Valley, OH"
                    className="min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                  <label className="inline-flex items-center gap-2 text-sm text-[var(--brand-muted)]">
                    <input
                      type="checkbox"
                      disabled={isSuspended}
                      checked={addressPublic}
                      onChange={(e) => setAddressPublic(e.target.checked)}
                    />
                    Show street address publicly (uncheck to share only after
                    RSVP)
                  </label>
                </div>
              ) : null}

              {needsJoinUrl ? (
                <div className="sm:col-span-2">
                  <label
                    htmlFor="event-join-url"
                    className="block text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Virtual Join URL (https:// only, kept private until RSVP)
                  </label>
                  <input
                    id="event-join-url"
                    type="url"
                    required={needsJoinUrl}
                    disabled={isSuspended}
                    value={joinUrl}
                    onChange={(e) => setJoinUrl(e.target.value)}
                    placeholder="https://meet.example.org/phonebank"
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                  />
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="event-visibility"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Visibility
                </label>
                <select
                  id="event-visibility"
                  disabled={isSuspended}
                  value={visibility}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) =>
                    setVisibility(e.target.value as "public" | "unlisted")
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted (link only)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="event-status"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Initial Status
                </label>
                <select
                  id="event-status"
                  disabled={isSuspended}
                  value={status}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) =>
                    setStatus(e.target.value as "draft" | "published")
                  }
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
                >
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="event-host-name"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Host Name (optional)
                </label>
                <input
                  id="event-host-name"
                  disabled={isSuspended}
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="Jordan Rivera"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="event-description"
                  className="block text-sm font-medium text-[var(--brand-ink)]"
                >
                  Description
                </label>
                <textarea
                  id="event-description"
                  rows={3}
                  disabled={isSuspended}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Bring comfortable shoes and a charged phone."
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-neutral-100"
                />
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--brand-ink)]">
                  Initial Shifts ({shiftRows.length})
                </h3>
                <button
                  type="button"
                  disabled={isSuspended}
                  onClick={() =>
                    setShiftRows((prev) => [...prev, defaultShiftTimes()])
                  }
                  className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-primary)] disabled:opacity-50"
                >
                  + Add Shift
                </button>
              </div>

              {shiftRows.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 items-end gap-2 sm:grid-cols-4"
                >
                  <div>
                    <label
                      htmlFor={`shift-start-${idx}`}
                      className="block text-xs text-[var(--brand-muted)]"
                    >
                      Start
                    </label>
                    <input
                      id={`shift-start-${idx}`}
                      type="datetime-local"
                      required
                      disabled={isSuspended}
                      value={row.starts_at}
                      onChange={(e) => {
                        const val = e.target.value;
                        setShiftRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, starts_at: val } : r,
                          ),
                        );
                      }}
                      className="mt-1 min-h-[40px] w-full rounded border border-[var(--brand-border)] bg-white px-2 text-xs disabled:bg-neutral-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`shift-end-${idx}`}
                      className="block text-xs text-[var(--brand-muted)]"
                    >
                      End
                    </label>
                    <input
                      id={`shift-end-${idx}`}
                      type="datetime-local"
                      required
                      disabled={isSuspended}
                      value={row.ends_at}
                      onChange={(e) => {
                        const val = e.target.value;
                        setShiftRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, ends_at: val } : r,
                          ),
                        );
                      }}
                      className="mt-1 min-h-[40px] w-full rounded border border-[var(--brand-border)] bg-white px-2 text-xs disabled:bg-neutral-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`shift-capacity-${idx}`}
                      className="block text-xs text-[var(--brand-muted)]"
                    >
                      Capacity (optional)
                    </label>
                    <input
                      id={`shift-capacity-${idx}`}
                      type="number"
                      min={1}
                      disabled={isSuspended}
                      value={row.capacity}
                      onChange={(e) => {
                        const val = e.target.value;
                        setShiftRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, capacity: val } : r,
                          ),
                        );
                      }}
                      placeholder="Unlimited"
                      className="mt-1 min-h-[40px] w-full rounded border border-[var(--brand-border)] bg-white px-2 text-xs disabled:bg-neutral-100"
                    />
                  </div>
                  <div>
                    {shiftRows.length > 1 ? (
                      <button
                        type="button"
                        disabled={isSuspended}
                        onClick={() =>
                          setShiftRows((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        className="min-h-[40px] rounded border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-800 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={isSuspended || busyId === "create"}
                className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {busyId === "create" ? "Creating..." : "Create Event"}
              </button>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Events Directory */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-[var(--brand-ink)]">
            {statusFilter === "all"
              ? "All Events"
              : statusFilter === "upcoming"
                ? "Upcoming Events"
                : statusFilter === "past"
                  ? "Past Events"
                  : "Canceled Events"}{" "}
            ({filteredEvents.length})
          </h2>
        </div>

        {displayedEvents.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center">
            <p className="text-base font-bold text-[var(--brand-ink)]">
              {events.length === 0
                ? "No events created yet"
                : "No events match your current filter"}
            </p>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              {events.length === 0
                ? "Create your first volunteer event to start collecting RSVPs."
                : "Try clearing your search or switching the status filter."}
            </p>
            {events.length === 0 && !isReadOnly ? (
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
              >
                + New Event
              </button>
            ) : null}
          </div>
        ) : (
          <>
            {displayedEvents.map((ev) => {
              const { shift: primaryShift, hasUpcoming } = getEventPrimaryShift(
                ev,
                nowMs,
              );
              return (
                <article
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/app/${orgSlug}/events/${ev.id}`}
                        className="text-lg font-bold tracking-tight text-[var(--brand-primary)] hover:underline"
                      >
                        {ev.title}
                      </Link>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                          ev.status === "published"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                            : ev.status === "cancelled"
                              ? "border-red-200 bg-red-50 text-red-800"
                              : "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-ink)]"
                        }`}
                      >
                        {formatEventStatusLabel(ev.status)}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
                          ev.visibility === "unlisted"
                            ? "border-amber-200 bg-amber-50 text-amber-950"
                            : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                        }`}
                      >
                        {formatEventVisibilityLabel(ev.visibility)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs font-medium text-[var(--brand-ink)]">
                      {primaryShift
                        ? `${hasUpcoming ? "Next shift: " : "Last shift: "}${formatShiftTimeRange(
                            primaryShift.starts_at,
                            primaryShift.ends_at,
                            orgTimezone,
                          )}`
                        : "No shifts scheduled"}
                    </p>
                    <p className="mt-1 text-xs text-[var(--brand-muted)]">
                      {formatEventTypeLabel(ev.event_type)} ·{" "}
                      {formatLocationTypeLabel(ev.location_type)} ·{" "}
                      {ev.shifts.length}{" "}
                      {pluralize(ev.shifts.length, "shift")}
                      {ev.location_type !== "virtual" && !ev.address_public
                        ? " · Private address"
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      href={`/app/${orgSlug}/events/${ev.id}?tab=checkin`}
                      className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                    >
                      Check-In
                    </Link>
                    <Link
                      href={`/app/${orgSlug}/events/${ev.id}?tab=edit`}
                      className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                    >
                      Edit
                    </Link>
                    {!isReadOnlyPlatformAdmin ? (
                      <>
                        <button
                          type="button"
                          disabled={isReadOnly || busyId === `dup:${ev.id}`}
                          onClick={() => handleDuplicate(ev.id, 7)}
                          className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-border)]/40 disabled:opacity-50"
                        >
                          Duplicate next week
                        </button>
                        {ev.status !== "cancelled" ? (
                          <InlineConfirmButton
                            label="Cancel Event"
                            confirmLabel="Cancel event — emails confirmed volunteers"
                            abortLabel="Keep Event"
                            busyLabel="Canceling..."
                            busy={busyId === `cancel:${ev.id}`}
                            disabled={isReadOnly}
                            onConfirm={() => handleCancel(ev.id)}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </article>
              );
            })}

            {hasMoreEvents ? (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() =>
                    setVisibleCount((prev) => prev + EVENTS_PAGE_SIZE)
                  }
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Show more events ({filteredEvents.length - visibleCount}{" "}
                  remaining)
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
