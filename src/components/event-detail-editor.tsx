"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  EventCheckInRoster,
  type RosterRsvpItem,
} from "@/components/event-checkin-roster";

export interface EventDetailShift {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: "active" | "cancelled";
  sequence: number;
}

export interface EventDetailData {
  id: string;
  title: string;
  description: string;
  description_html: string;
  event_type: string;
  location_type: "in_person" | "virtual" | "hybrid";
  address_text: string | null;
  address_public: boolean;
  join_url: string | null;
  visibility: "public" | "unlisted";
  status: "draft" | "published" | "cancelled";
  host_name: string | null;
  shifts: EventDetailShift[];
}

interface EventDetailEditorProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  initialEvent: EventDetailData;
  initialRsvps?: RosterRsvpItem[];
  initialTab?: "checkin" | "edit";
}

function toLocalInputValue(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function EventDetailEditor({
  orgSlug,
  orgTimezone,
  isSuspended,
  initialEvent,
  initialRsvps = [],
  initialTab = "edit",
}: EventDetailEditorProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"checkin" | "edit">(initialTab);
  const [eventData, setEventData] = useState<EventDetailData>(initialEvent);
  const [title, setTitle] = useState(initialEvent.title);
  const [description, setDescription] = useState(initialEvent.description);
  const [eventType, setEventType] = useState(initialEvent.event_type);
  const [locationType, setLocationType] = useState(initialEvent.location_type);
  const [addressText, setAddressText] = useState(initialEvent.address_text ?? "");
  const [addressPublic, setAddressPublic] = useState(initialEvent.address_public);
  const [joinUrl, setJoinUrl] = useState(initialEvent.join_url ?? "");
  const [visibility, setVisibility] = useState(initialEvent.visibility);
  const [status, setStatus] = useState<"draft" | "published">(
    initialEvent.status === "published" ? "published" : "draft",
  );
  const [hostName, setHostName] = useState(initialEvent.host_name ?? "");
  const [dayOffset, setDayOffset] = useState(7);

  const [newShiftStart, setNewShiftStart] = useState(() => {
    const d = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
    return toLocalInputValue(d.toISOString());
  });
  const [newShiftEnd, setNewShiftEnd] = useState(() => {
    const d = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000 + 2 * 3600_000);
    d.setMinutes(0, 0, 0);
    return toLocalInputValue(d.toISOString());
  });
  const [newShiftCap, setNewShiftCap] = useState("");
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [editShiftStart, setEditShiftStart] = useState("");
  const [editShiftEnd, setEditShiftEnd] = useState("");
  const [editShiftCap, setEditShiftCap] = useState("");

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const locked = isSuspended || eventData.status === "cancelled";

  async function reloadEvent() {
    const res = await fetch(`/api/orgs/${orgSlug}/events/${eventData.id}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { event: EventDetailData };
      setEventData(data.event);
    }
  }

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked) {
      return;
    }
    setBusy("save");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/events/${eventData.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        event?: { description_html: string; status: EventDetailData["status"] };
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update event.");
        return;
      }
      setFeedback("Event saved.");
      await reloadEvent();
    } catch {
      setError("Network error while saving event.");
    } finally {
      setBusy(null);
    }
  }

  async function handleDuplicate() {
    if (isSuspended) {
      return;
    }
    setBusy("duplicate");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/duplicate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ day_offset: dayOffset }),
        },
      );
      const data = (await res.json()) as { error?: string; eventId?: string };
      if (!res.ok || !data.eventId) {
        setError(data.error ?? "Failed to duplicate event.");
        return;
      }
      router.push(`/app/${orgSlug}/events/${data.eventId}`);
      router.refresh();
    } catch {
      setError("Network error while duplicating event.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCancelEvent() {
    if (locked) {
      return;
    }
    setBusy("cancel_event");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/cancel`,
        { method: "POST" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel event.");
        return;
      }
      setFeedback("Event canceled. Upcoming confirmed volunteers will receive a cancelation email.");
      await reloadEvent();
    } catch {
      setError("Network error while cancelling event.");
    } finally {
      setBusy(null);
    }
  }

  async function handleAddShift(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked) {
      return;
    }
    setBusy("add_shift");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/shifts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            starts_at: new Date(newShiftStart).toISOString(),
            ends_at: new Date(newShiftEnd).toISOString(),
            capacity: newShiftCap.trim() ? Number(newShiftCap) : null,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to add shift.");
        return;
      }
      setFeedback("Shift added.");
      setNewShiftCap("");
      await reloadEvent();
    } catch {
      setError("Network error while adding shift.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCancelShift(shiftId: string) {
    if (locked) {
      return;
    }
    setBusy(`cancel_shift:${shiftId}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/shifts/${shiftId}/cancel`,
        { method: "POST" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel shift.");
        return;
      }
      setFeedback("Shift canceled.");
      await reloadEvent();
    } catch {
      setError("Network error while cancelling shift.");
    } finally {
      setBusy(null);
    }
  }

  function startEditingShift(shift: EventDetailShift) {
    setEditingShiftId(shift.id);
    setEditShiftStart(toLocalInputValue(shift.starts_at));
    setEditShiftEnd(toLocalInputValue(shift.ends_at));
    setEditShiftCap(shift.capacity === null ? "" : String(shift.capacity));
  }

  async function handleSaveShift(shiftId: string) {
    if (locked) {
      return;
    }
    setBusy(`save_shift:${shiftId}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/shifts/${shiftId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            starts_at: new Date(editShiftStart).toISOString(),
            ends_at: new Date(editShiftEnd).toISOString(),
            capacity: editShiftCap.trim() ? Number(editShiftCap) : null,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        queued_outbox_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update shift.");
        return;
      }
      setEditingShiftId(null);
      setFeedback(
        data.queued_outbox_count
          ? `Shift updated (${data.queued_outbox_count} notification(s) queued).`
          : "Shift updated.",
      );
      await reloadEvent();
    } catch {
      setError("Network error while updating shift.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm sm:p-6">
        <div>
          <Link
            href={`/app/${orgSlug}/events`}
            className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          >
            ← Back to Events
          </Link>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
            {eventData.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[var(--brand-muted)]">
            <span
              className={`inline-flex rounded-full border px-2.5 py-0.5 font-semibold capitalize ${
                eventData.status === "published"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : eventData.status === "cancelled"
                    ? "border-red-200 bg-red-50 text-red-800"
                    : "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-ink)]"
              }`}
            >
              {eventData.status}
            </span>
            <span>Timezone: {orgTimezone}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            aria-label="Duplicate day offset"
            value={dayOffset}
            onChange={(e) => setDayOffset(Number(e.target.value))}
            className="w-20 rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-xs"
          />
          <button
            type="button"
            disabled={isSuspended || busy === "duplicate"}
            onClick={handleDuplicate}
            className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] disabled:opacity-50"
          >
            Duplicate +{dayOffset}d
          </button>
          {eventData.status !== "cancelled" ? (
            <button
              type="button"
              disabled={locked || busy === "cancel_event"}
              onClick={handleCancelEvent}
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-800 disabled:opacity-50"
            >
              Cancel Event
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-[var(--brand-border)] pb-3" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "checkin"}
          onClick={() => setActiveTab("checkin")}
          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === "checkin"
              ? "bg-[var(--brand-primary)] text-white"
              : "bg-white text-[var(--brand-ink)] border border-[var(--brand-border)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Check-In &amp; Roster
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "edit"}
          onClick={() => setActiveTab("edit")}
          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === "edit"
              ? "bg-[var(--brand-primary)] text-white"
              : "bg-white text-[var(--brand-ink)] border border-[var(--brand-border)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Edit Event &amp; Shifts
        </button>
      </div>

      {activeTab === "checkin" ? (
        <EventCheckInRoster
          orgSlug={orgSlug}
          orgTimezone={orgTimezone}
          eventId={eventData.id}
          isSuspended={isSuspended}
          eventStatus={eventData.status}
          shifts={eventData.shifts}
          initialRsvps={initialRsvps}
        />
      ) : (
      <>
      {error ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {feedback ? (
        <p role="status" className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]">
          {feedback}
        </p>
      ) : null}

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-[var(--brand-ink)]">Event Details</h2>
        <form onSubmit={handleSave} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium">Title</label>
            <input
              required
              disabled={locked}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
            />
          </div>
          <div>
            <label className="block text-sm font-medium">Event Type</label>
            <select
              disabled={locked}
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
            <label className="block text-sm font-medium">Location Type</label>
            <select
              disabled={locked}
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
          <div className="sm:col-span-2 space-y-2">
            <label className="block text-sm font-medium">Street Address</label>
            <input
              disabled={locked}
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
              className="w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
            />
            <label className="inline-flex items-center gap-2 text-sm text-[var(--brand-muted)]">
              <input
                type="checkbox"
                disabled={locked}
                checked={addressPublic}
                onChange={(e) => setAddressPublic(e.target.checked)}
              />
              Show street address publicly (uncheck to mask until RSVP)
            </label>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium">Join URL (https://)</label>
            <input
              type="url"
              disabled={locked}
              value={joinUrl}
              onChange={(e) => setJoinUrl(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
            />
          </div>
          <div>
            <label className="block text-sm font-medium">Visibility</label>
            <select
              disabled={locked}
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as "public" | "unlisted")}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
            >
              <option value="public">public</option>
              <option value="unlisted">unlisted</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium">Status</label>
            <select
              disabled={locked}
              value={status}
              onChange={(e) => setStatus(e.target.value as "draft" | "published")}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
            >
              <option value="draft">draft</option>
              <option value="published">published</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium">Host Name</label>
            <input
              disabled={locked}
              value={hostName}
              onChange={(e) => setHostName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium">Description (Markdown)</label>
            <textarea
              rows={4}
              disabled={locked}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={locked || busy === "save"}
              className="rounded-lg bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy === "save" ? "Saving..." : "Save Event"}
            </button>
          </div>
        </form>

        <div className="mt-6 border-t border-[var(--brand-border)] pt-4">
          <p className="text-xs font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
            Sanitized Markdown Preview
          </p>
          <div
            className="prose prose-sm mt-2 max-w-none text-[var(--brand-ink)]"
            dangerouslySetInnerHTML={{ __html: eventData.description_html }}
          />
        </div>
      </section>

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-[var(--brand-ink)]">
          Shifts ({eventData.shifts.length})
        </h2>

        <form onSubmit={handleAddShift} className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
          <div>
            <label className="block text-xs text-[var(--brand-muted)]">Start</label>
            <input
              type="datetime-local"
              required
              disabled={locked}
              value={newShiftStart}
              onChange={(e) => setNewShiftStart(e.target.value)}
              className="mt-1 rounded border border-[var(--brand-border)] bg-white px-2.5 py-1.5 text-xs disabled:bg-gray-100"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--brand-muted)]">End</label>
            <input
              type="datetime-local"
              required
              disabled={locked}
              value={newShiftEnd}
              onChange={(e) => setNewShiftEnd(e.target.value)}
              className="mt-1 rounded border border-[var(--brand-border)] bg-white px-2.5 py-1.5 text-xs disabled:bg-gray-100"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--brand-muted)]">Capacity</label>
            <input
              type="number"
              min={1}
              disabled={locked}
              value={newShiftCap}
              onChange={(e) => setNewShiftCap(e.target.value)}
              placeholder="Unlimited"
              className="mt-1 w-24 rounded border border-[var(--brand-border)] bg-white px-2.5 py-1.5 text-xs disabled:bg-gray-100"
            />
          </div>
          <button
            type="submit"
            disabled={locked || busy === "add_shift"}
            className="rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            Add Shift
          </button>
        </form>

        <ul className="mt-4 divide-y divide-[var(--brand-border)]">
          {eventData.shifts.map((shift) => {
            const isEditing = editingShiftId === shift.id;
            return (
              <li key={shift.id} className="space-y-3 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-[var(--brand-ink)]">
                      {new Date(shift.starts_at).toLocaleString()} –{" "}
                      {new Date(shift.ends_at).toLocaleString()}
                    </p>
                    <p className="text-xs text-[var(--brand-muted)]">
                      Status: {shift.status} · Capacity:{" "}
                      {shift.capacity ?? "unlimited"} · Sequence:{" "}
                      {shift.sequence}
                    </p>
                  </div>
                  {shift.status === "active" ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() =>
                          isEditing
                            ? setEditingShiftId(null)
                            : startEditingShift(shift)
                        }
                        className="rounded border border-[var(--brand-border)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--brand-ink)] disabled:opacity-50"
                      >
                        {isEditing ? "Close" : "Edit"}
                      </button>
                      <button
                        type="button"
                        disabled={locked || busy === `cancel_shift:${shift.id}`}
                        onClick={() => handleCancelShift(shift.id)}
                        className="rounded border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 disabled:opacity-50"
                      >
                        Cancel Shift
                      </button>
                    </div>
                  ) : null}
                </div>

                {isEditing ? (
                  <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                    <div>
                      <label className="block text-xs text-[var(--brand-muted)]">
                        Start
                      </label>
                      <input
                        type="datetime-local"
                        disabled={locked}
                        value={editShiftStart}
                        onChange={(e) => setEditShiftStart(e.target.value)}
                        className="mt-1 rounded border border-[var(--brand-border)] bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--brand-muted)]">
                        End
                      </label>
                      <input
                        type="datetime-local"
                        disabled={locked}
                        value={editShiftEnd}
                        onChange={(e) => setEditShiftEnd(e.target.value)}
                        className="mt-1 rounded border border-[var(--brand-border)] bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--brand-muted)]">
                        Capacity
                      </label>
                      <input
                        type="number"
                        min={1}
                        disabled={locked}
                        value={editShiftCap}
                        onChange={(e) => setEditShiftCap(e.target.value)}
                        placeholder="Unlimited"
                        className="mt-1 w-24 rounded border border-[var(--brand-border)] bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={locked || busy === `save_shift:${shift.id}`}
                      onClick={() => handleSaveShift(shift.id)}
                      className="rounded bg-[var(--brand-primary)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Save Shift
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
      </>
      )}
    </div>
  );
}
