"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import {
  EventCheckInRoster,
  type RosterRsvpItem,
} from "@/components/event-checkin-roster";
import { EventHostManager } from "@/components/event-host-manager";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import { QrCodeSvg } from "@/components/qr-code-svg";
import { useUnsavedChangesWarning } from "@/hooks/use-unsaved-changes-warning";
import { preventEnterSubmitOnSelect } from "@/lib/calling/script-utils";
import {
  ACCESSIBILITY_FLAG_LABELS,
  ACCESSIBILITY_FLAGS,
  type AccessibilityFlag,
} from "@/lib/validation/event";
import {
  formatEventStatusLabel,
  formatEventTypeLabel,
  formatEventVisibilityLabel,
  formatLocationTypeLabel,
  formatShiftStatusLabel,
  formatTimezoneLabel,
  pluralize,
} from "@/lib/ui/format";

export interface EventDetailShift {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  waitlist_enabled?: boolean;
  status: "active" | "cancelled";
  sequence: number;
}

export interface EventDetailData {
  id: string;
  series_id?: string | null;
  occurrence_index?: number | null;
  series_detached_at?: string | null;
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
  hero_image_url?: string | null;
  accessibility_flags?: string[];
  accessibility_note?: string | null;
  event_tags?: string[];
  shifts: EventDetailShift[];
}

interface EventDetailEditorProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin?: boolean;
  initialEvent: EventDetailData;
  initialRsvps?: RosterRsvpItem[];
  initialWaitlistCounts?: Record<string, number>;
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
  isReadOnlyPlatformAdmin = false,
  initialEvent,
  initialRsvps = [],
  initialWaitlistCounts = {},
  initialTab = "checkin",
}: EventDetailEditorProps) {
  const isReadOnly = isSuspended || isReadOnlyPlatformAdmin;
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
  const [heroImageUrl, setHeroImageUrl] = useState<string | null>(
    initialEvent.hero_image_url ?? null,
  );
  const [uploadingHero, setUploadingHero] = useState(false);
  const [accessibilityFlags, setAccessibilityFlags] = useState<string[]>(
    initialEvent.accessibility_flags ?? [],
  );
  const [accessibilityNote, setAccessibilityNote] = useState(
    initialEvent.accessibility_note ?? "",
  );
  const [eventTagsText, setEventTagsText] = useState(
    (initialEvent.event_tags ?? []).join(", "),
  );
  const [showShareQr, setShowShareQr] = useState(false);
  const [copiedPublicLink, setCopiedPublicLink] = useState(false);
  const [dayOffset, setDayOffset] = useState(7);

  const confirmedVolunteerCount = useMemo(() => {
    const activeShiftIds = new Set(
      eventData.shifts.filter((s) => s.status === "active").map((s) => s.id),
    );
    const people = new Set<string>();
    for (const rsvp of initialRsvps) {
      if (rsvp.status === "confirmed" && activeShiftIds.has(rsvp.shift_id)) {
        people.add(rsvp.person_id);
      }
    }
    return people.size;
  }, [eventData.shifts, initialRsvps]);

  const confirmedCountByShift = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rsvp of initialRsvps) {
      if (rsvp.status === "confirmed") {
        counts.set(rsvp.shift_id, (counts.get(rsvp.shift_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [initialRsvps]);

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
  const [editShiftWaitlist, setEditShiftWaitlist] = useState(false);

  // Recurring series update/cancel controls
  const [showSeriesEdit, setShowSeriesEdit] = useState(false);
  const [seriesUpdateTitle, setSeriesUpdateTitle] = useState("");
  const [seriesUpdateTimeDelta, setSeriesUpdateTimeDelta] = useState("0");
  const [seriesUpdateCapacity, setSeriesUpdateCapacity] = useState("");
  const [seriesIncludeDetached, setSeriesIncludeDetached] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pendingTabSwitch, setPendingTabSwitch] = useState<"checkin" | null>(null);

  const locked = isReadOnly || eventData.status === "cancelled";
  const savedStatus: "draft" | "published" =
    eventData.status === "published" ? "published" : "draft";

  const normalizedDraftTags = useMemo(
    () => [
      ...new Set(
        eventTagsText
          .split(",")
          .map((t) => t.trim().toLowerCase().replace(/\s+/g, "-"))
          .filter(Boolean),
      ),
    ],
    [eventTagsText],
  );

  const isDetailsDirty =
    !locked &&
    (title !== eventData.title ||
      description !== eventData.description ||
      eventType !== eventData.event_type ||
      locationType !== eventData.location_type ||
      addressText !== (eventData.address_text ?? "") ||
      addressPublic !== eventData.address_public ||
      joinUrl !== (eventData.join_url ?? "") ||
      visibility !== eventData.visibility ||
      status !== savedStatus ||
      hostName !== (eventData.host_name ?? "") ||
      accessibilityNote !== (eventData.accessibility_note ?? "") ||
      [...accessibilityFlags].sort().join(",") !==
        [...(eventData.accessibility_flags ?? [])].sort().join(",") ||
      normalizedDraftTags.join(",") !==
        (eventData.event_tags ?? []).join(","));

  const isDirty = !locked && (isDetailsDirty || editingShiftId !== null);
  useUnsavedChangesWarning(isDirty);

  function resetEventDetailsDraft() {
    setTitle(eventData.title);
    setDescription(eventData.description);
    setEventType(eventData.event_type);
    setLocationType(eventData.location_type);
    setAddressText(eventData.address_text ?? "");
    setAddressPublic(eventData.address_public);
    setJoinUrl(eventData.join_url ?? "");
    setVisibility(eventData.visibility);
    setStatus(savedStatus);
    setHostName(eventData.host_name ?? "");
    setAccessibilityFlags(eventData.accessibility_flags ?? []);
    setAccessibilityNote(eventData.accessibility_note ?? "");
    setEventTagsText((eventData.event_tags ?? []).join(", "));
    setEditingShiftId(null);
    setPendingTabSwitch(null);
  }

  function requestTabChange(nextTab: "checkin" | "edit") {
    if (nextTab === activeTab) return;
    if (activeTab === "edit" && nextTab === "checkin" && isDirty) {
      setPendingTabSwitch("checkin");
      return;
    }
    setPendingTabSwitch(null);
    setActiveTab(nextTab);
  }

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
          accessibility_flags: accessibilityFlags,
          accessibility_note: accessibilityNote.trim() || null,
          event_tags: normalizedDraftTags,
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

  async function handleHeroUpload(file: File) {
    if (locked) return;
    setUploadingHero(true);
    setError(null);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/events/${encodeURIComponent(eventData.id)}/hero-image`,
        { method: "POST", body: form },
      );
      const data = (await res.json()) as {
        hero_image_url?: string;
        error?: string;
      };
      if (!res.ok || !data.hero_image_url) {
        setError(data.error ?? "Could not upload hero image.");
        return;
      }
      setHeroImageUrl(data.hero_image_url);
      setEventData((prev) => ({
        ...prev,
        hero_image_url: data.hero_image_url,
      }));
      setFeedback("Event hero image uploaded.");
    } catch {
      setError("Network error while uploading hero image.");
    } finally {
      setUploadingHero(false);
    }
  }

  async function handleHeroRemove() {
    if (locked) return;
    setUploadingHero(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/events/${encodeURIComponent(eventData.id)}/hero-image`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not remove hero image.");
        return;
      }
      setHeroImageUrl(null);
      setEventData((prev) => ({ ...prev, hero_image_url: null }));
      setFeedback("Event hero image removed.");
    } catch {
      setError("Network error while removing hero image.");
    } finally {
      setUploadingHero(false);
    }
  }

  function toggleAccessibilityFlag(flag: AccessibilityFlag) {
    setAccessibilityFlags((prev) =>
      prev.includes(flag) ? prev.filter((f) => f !== flag) : [...prev, flag],
    );
  }

  async function handleDuplicate() {
    if (isReadOnly) {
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
      setError("Network error while canceling event.");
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
      setError("Network error while canceling shift.");
    } finally {
      setBusy(null);
    }
  }

  function startEditingShift(shift: EventDetailShift) {
    setEditingShiftId(shift.id);
    setEditShiftStart(toLocalInputValue(shift.starts_at));
    setEditShiftEnd(toLocalInputValue(shift.ends_at));
    setEditShiftCap(shift.capacity === null ? "" : String(shift.capacity));
    setEditShiftWaitlist(Boolean(shift.waitlist_enabled));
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
            waitlist_enabled: editShiftWaitlist,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        queued_outbox_count?: number;
        promoted_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update shift.");
        return;
      }
      setEditingShiftId(null);
      const parts: string[] = [];
      if (data.queued_outbox_count) {
        parts.push(`${pluralize(data.queued_outbox_count, "notification")} queued`);
      }
      if (data.promoted_count) {
        parts.push(`${pluralize(data.promoted_count, "waitlisted volunteer")} promoted`);
      }
      setFeedback(
        parts.length > 0 ? `Shift updated (${parts.join(", ")}).` : "Shift updated.",
      );
      await reloadEvent();
    } catch {
      setError("Network error while updating shift.");
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleWaitlist(shift: EventDetailShift) {
    if (locked) {
      return;
    }
    setBusy(`waitlist:${shift.id}`);
    setError(null);
    setFeedback(null);
    const nextVal = !Boolean(shift.waitlist_enabled);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventData.id}/shifts/${shift.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ waitlist_enabled: nextVal }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update waitlist setting.");
        return;
      }
      setFeedback(nextVal ? "Waitlist enabled for this shift." : "Waitlist disabled for this shift.");
      await reloadEvent();
    } catch {
      setError("Network error while updating waitlist setting.");
    } finally {
      setBusy(null);
    }
  }

  async function handleUpdateSeries(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!eventData.series_id || isReadOnly) {
      return;
    }
    setBusy("update_series");
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        scope: "future_unstarted",
        include_detached: seriesIncludeDetached,
      };
      if (seriesUpdateTitle.trim()) {
        payload.title = seriesUpdateTitle.trim();
      }
      const delta = Number(seriesUpdateTimeDelta);
      if (Number.isFinite(delta) && delta !== 0) {
        payload.time_delta_minutes = delta;
      }
      if (seriesUpdateCapacity.trim()) {
        payload.capacity = Number(seriesUpdateCapacity);
      }
      const res = await fetch(
        `/api/orgs/${orgSlug}/event-series/${eventData.series_id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        updated_events?: number;
        promoted_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update recurring series.");
        return;
      }
      setShowSeriesEdit(false);
      setSeriesUpdateTitle("");
      setSeriesUpdateTimeDelta("0");
      setSeriesUpdateCapacity("");
      setFeedback(
        `Updated ${pluralize(data.updated_events ?? 0, "future event")}${
          data.promoted_count
            ? ` and promoted ${pluralize(data.promoted_count, "waitlisted volunteer")}`
            : ""
        }.`,
      );
      await reloadEvent();
    } catch {
      setError("Network error while updating recurring series.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCancelSeries() {
    if (!eventData.series_id || isReadOnly) {
      return;
    }
    setBusy("cancel_series");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/event-series/${eventData.series_id}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ include_detached: seriesIncludeDetached }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        cancelled_events?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel recurring series.");
        return;
      }
      setFeedback(
        `Canceled ${pluralize(data.cancelled_events ?? 0, "future event")} in this series.`,
      );
      await reloadEvent();
    } catch {
      setError("Network error while canceling recurring series.");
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
              className={`inline-flex rounded-full border px-2.5 py-0.5 font-semibold ${
                eventData.status === "published"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : eventData.status === "cancelled"
                    ? "border-red-200 bg-red-50 text-red-800"
                    : "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-ink)]"
              }`}
            >
              {formatEventStatusLabel(eventData.status)}
            </span>
            <span>Time zone: {formatTimezoneLabel(orgTimezone)}</span>
          </div>
        </div>

        {!isReadOnlyPlatformAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            {eventData.status === "published" ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const url =
                      typeof window !== "undefined"
                        ? `${window.location.origin}/${orgSlug}/events/${eventData.id}`
                        : `/${orgSlug}/events/${eventData.id}`;
                    void navigator.clipboard
                      ?.writeText(url)
                      .then(() => {
                        setCopiedPublicLink(true);
                        window.setTimeout(() => setCopiedPublicLink(false), 2000);
                      })
                      .catch(() => undefined);
                  }}
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {copiedPublicLink ? "RSVP link copied ✓" : "Copy RSVP link"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowShareQr((prev) => !prev)}
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {showShareQr ? "Hide QR" : "Share QR"}
                </button>
              </>
            ) : null}
            <a
              href={`/api/orgs/${orgSlug}/events/${eventData.id}/roster.csv`}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Export Roster CSV
            </a>
            <div className="flex items-center gap-1.5">
              <input
                id="duplicate-day-offset"
                type="number"
                min={1}
                value={dayOffset}
                onChange={(e) => setDayOffset(Number(e.target.value))}
                className="w-16 rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-xs"
              />
              <label
                htmlFor="duplicate-day-offset"
                className="text-xs text-[var(--brand-muted)]"
              >
                days later
              </label>
            </div>
            <button
              type="button"
              disabled={isReadOnly || busy === "duplicate"}
              onClick={handleDuplicate}
              className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] disabled:opacity-50"
            >
              {busy === "duplicate" ? "Duplicating..." : "Duplicate Event"}
            </button>
          </div>
        ) : null}
      </div>

      {eventData.series_id ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <span className="font-semibold text-[var(--brand-ink)]">
                Part of a recurring series
              </span>
              {eventData.occurrence_index ? (
                <span className="ml-2 text-xs text-[var(--brand-muted)]">
                  Occurrence #{eventData.occurrence_index}
                </span>
              ) : null}
              {eventData.series_detached_at ? (
                <span className="ml-2 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-950">
                  Detached from series edits
                </span>
              ) : null}
            </div>
            {!isReadOnlyPlatformAdmin ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => setShowSeriesEdit((prev) => !prev)}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-canvas)] disabled:opacity-50"
                >
                  {showSeriesEdit ? "Close" : "Update Future Events"}
                </button>
                <InlineConfirmButton
                  label="Cancel Future Series"
                  confirmLabel="Cancel all future unstarted events"
                  abortLabel="Keep Series"
                  busyLabel="Canceling..."
                  busy={busy === "cancel_series"}
                  disabled={isReadOnly}
                  onConfirm={handleCancelSeries}
                />
              </div>
            ) : null}
          </div>

          {showSeriesEdit && !isReadOnlyPlatformAdmin ? (
            <form
              onSubmit={handleUpdateSeries}
              className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-[var(--brand-border)] bg-white p-4 sm:grid-cols-3"
            >
              <div>
                <label className="block text-xs font-medium text-[var(--brand-muted)]">
                  New Title (optional)
                </label>
                <input
                  type="text"
                  value={seriesUpdateTitle}
                  onChange={(e) => setSeriesUpdateTitle(e.target.value)}
                  placeholder="Leave blank to keep"
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--brand-muted)]">
                  Shift Start Delta (minutes)
                </label>
                <input
                  type="number"
                  min={-720}
                  max={720}
                  value={seriesUpdateTimeDelta}
                  onChange={(e) => setSeriesUpdateTimeDelta(e.target.value)}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--brand-muted)]">
                  New Capacity (optional)
                </label>
                <input
                  type="number"
                  min={1}
                  value={seriesUpdateCapacity}
                  onChange={(e) => setSeriesUpdateCapacity(e.target.value)}
                  placeholder="Leave blank to keep"
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-3">
                <label className="inline-flex items-center gap-2 text-xs text-[var(--brand-ink)]">
                  <input
                    type="checkbox"
                    checked={seriesIncludeDetached}
                    onChange={(e) => setSeriesIncludeDetached(e.target.checked)}
                  />
                  Include events edited individually
                </label>
                <button
                  type="submit"
                  disabled={isReadOnly || busy === "update_series"}
                  className="min-h-[38px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                >
                  {busy === "update_series"
                    ? "Updating..."
                    : "Apply to Future Events"}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--brand-border)] pb-3" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "checkin"}
          onClick={() => requestTabChange("checkin")}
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
          onClick={() => requestTabChange("edit")}
          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === "edit"
              ? "bg-[var(--brand-primary)] text-white"
              : "bg-white text-[var(--brand-ink)] border border-[var(--brand-border)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Edit Event &amp; Shifts{isDirty ? " •" : ""}
        </button>
      </div>

      {showShareQr && eventData.status === "published" ? (
        <div className="inline-flex items-center gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
          <QrCodeSvg
            value={
              typeof window !== "undefined"
                ? `${window.location.origin}/${orgSlug}/events/${eventData.id}`
                : `/${orgSlug}/events/${eventData.id}`
            }
            size={128}
            label={`QR code for ${eventData.title}`}
          />
          <div className="max-w-xs text-xs text-[var(--brand-muted)]">
            <p className="font-bold text-[var(--brand-ink)]">Share RSVP link</p>
            <p className="mt-1">
              Scan to open the public event page and RSVP without an account.
            </p>
          </div>
        </div>
      ) : null}

      {pendingTabSwitch ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <span>
            You have unsaved changes on this event. Switch to Check-In &amp; Roster and discard them?
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetEventDetailsDraft();
                setActiveTab(pendingTabSwitch);
              }}
              className="min-h-[36px] rounded-lg bg-amber-900 px-3.5 text-xs font-semibold text-white hover:bg-amber-800"
            >
              Discard &amp; Switch
            </button>
            <button
              type="button"
              onClick={() => setPendingTabSwitch(null)}
              className="min-h-[36px] rounded-lg border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
            >
              Keep Editing
            </button>
          </div>
        </div>
      ) : null}

      {activeTab === "checkin" ? (
        <div className="space-y-8">
          <EventCheckInRoster
            orgSlug={orgSlug}
            orgTimezone={orgTimezone}
            eventId={eventData.id}
            isSuspended={isSuspended}
            isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
            eventStatus={eventData.status}
            shifts={eventData.shifts}
            initialRsvps={initialRsvps}
          />
          <EventHostManager
            orgSlug={orgSlug}
            eventId={eventData.id}
            isSuspended={isSuspended}
            isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
          />
        </div>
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-[var(--brand-ink)]">Event Details</h2>
              {isDetailsDirty ? (
                <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
                  Unsaved changes
                </span>
              ) : null}
            </div>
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
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) => setEventType(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
                >
                  {(["canvass", "phonebank", "meeting", "training", "fundraiser", "other"] as const).map(
                    (t) => (
                      <option key={t} value={t}>
                        {formatEventTypeLabel(t)}
                      </option>
                    ),
                  )}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium">Location Type</label>
                <select
                  disabled={locked}
                  value={locationType}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) =>
                    setLocationType(e.target.value as "in_person" | "virtual" | "hybrid")
                  }
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
                >
                  {(["in_person", "virtual", "hybrid"] as const).map((loc) => (
                    <option key={loc} value={loc}>
                      {formatLocationTypeLabel(loc)}
                    </option>
                  ))}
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
                  Show street address publicly (uncheck to share only after RSVP)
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
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) => setVisibility(e.target.value as "public" | "unlisted")}
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
                >
                  {(["public", "unlisted"] as const).map((v) => (
                    <option key={v} value={v}>
                      {formatEventVisibilityLabel(v)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium">Status</label>
                <select
                  disabled={locked}
                  value={status}
                  onKeyDown={preventEnterSubmitOnSelect}
                  onChange={(e) => setStatus(e.target.value as "draft" | "published")}
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
                >
                  {(["draft", "published"] as const).map((s) => (
                    <option key={s} value={s}>
                      {formatEventStatusLabel(s)}
                    </option>
                  ))}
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

              {/* Event Hero Image (16:9 server-mediated upload) */}
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:col-span-2">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  Event Hero Image (16:9)
                </p>
                {heroImageUrl ? (
                  <div className="mt-3 overflow-hidden rounded-xl border border-[var(--brand-border)] bg-white">
                    <div className="aspect-video w-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={heroImageUrl}
                        alt={`${eventData.title} banner preview`}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  </div>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <input
                    id="event-hero-upload"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={locked || uploadingHero}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void handleHeroUpload(file);
                      }
                      e.target.value = "";
                    }}
                    className="text-xs text-[var(--brand-muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--brand-border-strong)] file:bg-white file:px-3 file:py-2 file:text-xs file:font-semibold file:text-[var(--brand-ink)] hover:file:bg-[var(--brand-surface)] disabled:opacity-60"
                  />
                  {heroImageUrl ? (
                    <button
                      type="button"
                      disabled={locked || uploadingHero}
                      onClick={() => void handleHeroRemove()}
                      className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
                    >
                      {uploadingHero ? "Updating..." : "Remove image"}
                    </button>
                  ) : null}
                </div>
                <p className="mt-1.5 text-xs text-[var(--brand-muted)]">
                  JPEG, PNG, or WebP. EXIF and GPS metadata are stripped automatically.
                </p>
              </div>

              {/* Accessibility Checklist & Note */}
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:col-span-2">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  Accessibility
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {ACCESSIBILITY_FLAGS.map((flag) => (
                    <label
                      key={flag}
                      className="flex items-center gap-2 text-xs font-medium text-[var(--brand-ink)]"
                    >
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={accessibilityFlags.includes(flag)}
                        onChange={() => toggleAccessibilityFlag(flag)}
                        className="h-4 w-4 rounded border-[var(--brand-border-strong)] accent-[var(--brand-primary)]"
                      />
                      <span>{ACCESSIBILITY_FLAG_LABELS[flag]}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-3">
                  <label
                    htmlFor="event-accessibility-note"
                    className="block text-xs font-medium text-[var(--brand-ink)]"
                  >
                    Accessibility note (optional)
                  </label>
                  <textarea
                    id="event-accessibility-note"
                    rows={2}
                    maxLength={500}
                    disabled={locked}
                    value={accessibilityNote}
                    onChange={(e) => setAccessibilityNote(e.target.value)}
                    placeholder="Step-free entrance on Oak St., quiet seating inside."
                    className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
                  />
                </div>
              </div>

              {/* Filterable Event Tags */}
              <div className="sm:col-span-2">
                <label
                  htmlFor="event-tags-input"
                  className="block text-sm font-medium"
                >
                  Event Tags (comma-separated)
                </label>
                <input
                  id="event-tags-input"
                  type="text"
                  disabled={locked}
                  value={eventTagsText}
                  onChange={(e) => setEventTagsText(e.target.value)}
                  placeholder="weekend, spanish, family-friendly"
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
                />
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Shown as filterable tags on your public campaign events page (up to 10).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                <button
                  type="submit"
                  disabled={locked || busy === "save" || !isDetailsDirty}
                  className="min-h-[44px] rounded-lg bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {busy === "save" ? "Saving..." : "Save Event"}
                </button>
                {isDetailsDirty ? (
                  <button
                    type="button"
                    disabled={busy === "save"}
                    onClick={resetEventDetailsDraft}
                    className="min-h-[44px] rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                  >
                    Discard Changes
                  </button>
                ) : !locked ? (
                  <span className="text-xs text-[var(--brand-muted)]">
                    All changes saved
                  </span>
                ) : null}
              </div>
            </form>

            <div className="mt-6 border-t border-[var(--brand-border)] pt-4">
              <p className="text-xs font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
                Description Preview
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
                const shiftConfirmedCount = confirmedCountByShift.get(shift.id) ?? 0;
                const cancelShiftConfirmLabel =
                  shiftConfirmedCount > 0
                    ? `Cancel shift — emails ${pluralize(shiftConfirmedCount, "volunteer")}`
                    : "Cancel shift — removes this slot";
                return (
                  <li key={shift.id} className="space-y-3 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="font-medium text-[var(--brand-ink)]">
                          {new Date(shift.starts_at).toLocaleString()} –{" "}
                          {new Date(shift.ends_at).toLocaleString()}
                        </p>
                        <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--brand-muted)]">
                          <span>
                            Status: {formatShiftStatusLabel(shift.status)} · Capacity:{" "}
                            {shift.capacity ?? "Unlimited"}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              shift.waitlist_enabled
                                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                                : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                            }`}
                          >
                            {shift.waitlist_enabled ? "Waitlist on" : "Waitlist off"}
                          </span>
                          {(initialWaitlistCounts[shift.id] ?? 0) > 0 ? (
                            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                              {initialWaitlistCounts[shift.id]} waiting
                            </span>
                          ) : null}
                        </p>
                      </div>
                      {shift.status === "active" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={locked || busy === `waitlist:${shift.id}`}
                            onClick={() => void handleToggleWaitlist(shift)}
                            className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3 py-1.5 text-xs font-medium text-[var(--brand-ink)] disabled:opacity-50"
                          >
                            {shift.waitlist_enabled
                              ? "Disable Waitlist"
                              : "Enable Waitlist"}
                          </button>
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() =>
                              isEditing
                                ? setEditingShiftId(null)
                                : startEditingShift(shift)
                            }
                            className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--brand-ink)] disabled:opacity-50"
                          >
                            {isEditing ? "Discard Changes" : "Edit Shift"}
                          </button>
                          <InlineConfirmButton
                            label="Cancel Shift"
                            confirmLabel={cancelShiftConfirmLabel}
                            abortLabel="Keep Shift"
                            busyLabel="Canceling..."
                            busy={busy === `cancel_shift:${shift.id}`}
                            disabled={locked}
                            onConfirm={() => handleCancelShift(shift.id)}
                          />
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
                        <label className="inline-flex min-h-[36px] items-center gap-2 px-2 text-xs text-[var(--brand-ink)]">
                          <input
                            type="checkbox"
                            disabled={locked}
                            checked={editShiftWaitlist}
                            onChange={(e) => setEditShiftWaitlist(e.target.checked)}
                          />
                          Waitlist
                        </label>
                        <button
                          type="button"
                          disabled={locked || busy === `save_shift:${shift.id}`}
                          onClick={() => handleSaveShift(shift.id)}
                          className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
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

          {eventData.status !== "cancelled" ? (
            <section className="rounded-2xl border border-red-200 bg-red-50/40 p-6 shadow-sm">
              <h2 className="text-base font-semibold text-red-900">Danger Zone</h2>
              <p className="mt-1 text-sm text-red-800">
                Canceling this event closes all shifts to new signups
                {confirmedVolunteerCount > 0
                  ? ` and sends a cancelation email to ${pluralize(confirmedVolunteerCount, "confirmed volunteer")}.`
                  : "."}
              </p>
              <div className="mt-4">
                <InlineConfirmButton
                  label="Cancel Event"
                  confirmLabel={
                    confirmedVolunteerCount > 0
                      ? `Cancel event — emails ${pluralize(confirmedVolunteerCount, "volunteer")}`
                      : "Cancel event — stops new signups"
                  }
                  abortLabel="Keep Event"
                  busyLabel="Canceling..."
                  size="md"
                  busy={busy === "cancel_event"}
                  disabled={locked}
                  onConfirm={handleCancelEvent}
                />
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
