"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";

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
  initialEvents: EventListItem[];
}

interface DraftShiftRow {
  starts_at: string;
  ends_at: string;
  capacity: string;
}

function defaultShiftTimes(): DraftShiftRow {
  const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
  return {
    starts_at: start.toISOString().slice(0, 16),
    ends_at: end.toISOString().slice(0, 16),
    capacity: "15",
  };
}

export function EventsManager({
  orgSlug,
  orgTimezone,
  isSuspended,
  initialEvents,
}: EventsManagerProps) {
  const [events, setEvents] = useState<EventListItem[]>(initialEvents);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [eventType, setEventType] = useState("canvass");
  const [locationType, setLocationType] = useState<"in_person" | "virtual" | "hybrid">("in_person");
  const [addressText, setAddressText] = useState("");
  const [addressPublic, setAddressPublic] = useState(true);
  const [joinUrl, setJoinUrl] = useState("");
  const [visibility, setVisibility] = useState<"public" | "unlisted">("public");
  const [status, setStatus] = useState<"draft" | "published">("draft");
  const [hostName, setHostName] = useState("");
  const [shiftRows, setShiftRows] = useState<DraftShiftRow[]>([defaultShiftTimes()]);

  async function reloadEvents() {
    const res = await fetch(`/api/orgs/${orgSlug}/events`, { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { events: EventListItem[] };
      setEvents(data.events);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSuspended) {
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
      setFeedback("Event created.");
      await reloadEvents();
    } catch {
      setError("Network error while creating event.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDuplicate(eventId: string, dayOffset = 7) {
    if (isSuspended) {
      return;
    }
    setBusyId(`dup:${eventId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/events/${eventId}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day_offset: dayOffset }),
      });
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
    if (isSuspended) {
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
      setError("Network error while cancelling event.");
    } finally {
      setBusyId(null);
    }
  }

  const needsAddress = locationType === "in_person" || locationType === "hybrid";
  const needsJoinUrl = locationType === "virtual" || locationType === "hybrid";

  return (
    <div className="space-y-8">
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
          Create Event
        </h2>
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          Times are formatted in your organization timezone ({orgTimezone}) on duplication.
        </p>

        <form onSubmit={handleCreate} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Event Title
              </label>
              <input
                required
                disabled={isSuspended}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Saturday Precinct Canvass"
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Event Type
              </label>
              <select
                disabled={isSuspended}
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
              >
                <option value="canvass">canvass</option>
                <option value="phonebank">phonebank</option>
                <option value="meeting">meeting</option>
                <option value="training">training</option>
                <option value="fundraiser">fundraiser</option>
                <option value="other">other</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Location Type
              </label>
              <select
                disabled={isSuspended}
                value={locationType}
                onChange={(e) =>
                  setLocationType(e.target.value as "in_person" | "virtual" | "hybrid")
                }
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
              >
                <option value="in_person">in_person</option>
                <option value="virtual">virtual</option>
                <option value="hybrid">hybrid</option>
              </select>
            </div>

            {needsAddress ? (
              <div className="sm:col-span-2 space-y-2">
                <label className="block text-sm font-medium text-[var(--brand-ink)]">
                  Street Address
                </label>
                <input
                  required={needsAddress}
                  disabled={isSuspended}
                  value={addressText}
                  onChange={(e) => setAddressText(e.target.value)}
                  placeholder="100 Main St, Maple Valley, OH"
                  className="w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
                />
                <label className="inline-flex items-center gap-2 text-sm text-[var(--brand-muted)]">
                  <input
                    type="checkbox"
                    disabled={isSuspended}
                    checked={addressPublic}
                    onChange={(e) => setAddressPublic(e.target.checked)}
                  />
                  Show street address publicly (uncheck to withhold until after RSVP)
                </label>
              </div>
            ) : null}

            {needsJoinUrl ? (
              <div className="sm:col-span-2">
                <label className="block text-sm font-medium text-[var(--brand-ink)]">
                  Virtual Join URL (https:// only, kept private until RSVP)
                </label>
                <input
                  type="url"
                  required={needsJoinUrl}
                  disabled={isSuspended}
                  value={joinUrl}
                  onChange={(e) => setJoinUrl(e.target.value)}
                  placeholder="https://meet.example.org/phonebank"
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
                />
              </div>
            ) : null}

            <div>
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Visibility
              </label>
              <select
                disabled={isSuspended}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as "public" | "unlisted")}
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
              >
                <option value="public">public</option>
                <option value="unlisted">unlisted</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Initial Status
              </label>
              <select
                disabled={isSuspended}
                value={status}
                onChange={(e) => setStatus(e.target.value as "draft" | "published")}
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
              >
                <option value="draft">draft</option>
                <option value="published">published</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Host Name (optional)
              </label>
              <input
                disabled={isSuspended}
                value={hostName}
                onChange={(e) => setHostName(e.target.value)}
                placeholder="Jordan Rivera"
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-[var(--brand-ink)]">
                Description (Markdown; raw HTML stripped, https:/mailto: links only)
              </label>
              <textarea
                rows={3}
                disabled={isSuspended}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Bring comfortable shoes and a charged phone."
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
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
                onClick={() => setShiftRows((prev) => [...prev, defaultShiftTimes()])}
                className="rounded border border-[var(--brand-border)] bg-white px-2.5 py-1 text-xs font-medium text-[var(--brand-primary)] disabled:opacity-50"
              >
                + Add Shift
              </button>
            </div>

            {shiftRows.map((row, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 gap-2 sm:grid-cols-4 items-end"
              >
                <div>
                  <label className="block text-xs text-[var(--brand-muted)]">Start</label>
                  <input
                    type="datetime-local"
                    required
                    disabled={isSuspended}
                    value={row.starts_at}
                    onChange={(e) => {
                      const val = e.target.value;
                      setShiftRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, starts_at: val } : r)),
                      );
                    }}
                    className="mt-1 w-full rounded border border-[var(--brand-border)] bg-white px-2 py-1.5 text-xs disabled:bg-gray-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--brand-muted)]">End</label>
                  <input
                    type="datetime-local"
                    required
                    disabled={isSuspended}
                    value={row.ends_at}
                    onChange={(e) => {
                      const val = e.target.value;
                      setShiftRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, ends_at: val } : r)),
                      );
                    }}
                    className="mt-1 w-full rounded border border-[var(--brand-border)] bg-white px-2 py-1.5 text-xs disabled:bg-gray-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--brand-muted)]">
                    Capacity (optional)
                  </label>
                  <input
                    type="number"
                    min={1}
                    disabled={isSuspended}
                    value={row.capacity}
                    onChange={(e) => {
                      const val = e.target.value;
                      setShiftRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, capacity: val } : r)),
                      );
                    }}
                    placeholder="Unlimited"
                    className="mt-1 w-full rounded border border-[var(--brand-border)] bg-white px-2 py-1.5 text-xs disabled:bg-gray-100"
                  />
                </div>
                <div>
                  {shiftRows.length > 1 ? (
                    <button
                      type="button"
                      disabled={isSuspended}
                      onClick={() =>
                        setShiftRows((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <button
            type="submit"
            disabled={isSuspended || busyId === "create"}
            className="rounded-lg bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
          >
            {busyId === "create" ? "Creating..." : "Create Event"}
          </button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
          All Events ({events.length})
        </h2>
        {events.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center">
            <p className="text-base font-bold text-[var(--brand-ink)]">
              No events created yet
            </p>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              Use the form above to publish your first volunteer event.
            </p>
          </div>
        ) : (
          events.map((ev) => (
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
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${
                      ev.status === "published"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                        : ev.status === "cancelled"
                          ? "border-red-200 bg-red-50 text-red-800"
                          : "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-ink)]"
                    }`}
                  >
                    {ev.status}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${
                      ev.visibility === "unlisted"
                        ? "border-amber-200 bg-amber-50 text-amber-950"
                        : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                    }`}
                  >
                    {ev.visibility}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[var(--brand-muted)]">
                  {ev.event_type} · {ev.location_type.replace("_", " ")} ·{" "}
                  {ev.shifts.length} shift{ev.shifts.length === 1 ? "" : "s"}
                  {ev.location_type !== "virtual" && !ev.address_public
                    ? " · private address"
                    : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/app/${orgSlug}/events/${ev.id}?tab=checkin`}
                  className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                >
                  Check-In
                </Link>
                <Link
                  href={`/app/${orgSlug}/events/${ev.id}`}
                  className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Edit
                </Link>
                <button
                  type="button"
                  disabled={isSuspended || busyId === `dup:${ev.id}`}
                  onClick={() => handleDuplicate(ev.id, 7)}
                  className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-border)]/40 disabled:opacity-50"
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
                    disabled={isSuspended}
                    onConfirm={() => handleCancel(ev.id)}
                  />
                ) : null}
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
