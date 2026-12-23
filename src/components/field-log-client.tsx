"use client";

import { useCallback, useMemo, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import type {
  BridgeEventOption,
  BridgeShiftOption,
  ResolvedFieldLogPrefill,
} from "@/lib/field-log-bridge";
import {
  FIELD_LOG_ACTIVITY_TYPES,
  type FieldLogActivityType,
} from "@/lib/validation/win-plan";

export interface FieldLogEntryItem {
  id: string;
  org_id: string;
  logged_by: string | null;
  event_id: string | null;
  shift_id: string | null;
  activity_date: string;
  activity_type: FieldLogActivityType;
  volunteers_attended: number;
  attempts: number;
  contacts: number;
  support_ids: number;
  notes: string;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  event_title: string | null;
  shift_starts_at: string | null;
}

interface FieldLogClientProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  role: "admin" | "organizer" | "platform_admin";
  currentUserId: string;
  todayDate: string;
  orgEvents: BridgeEventOption[];
  orgShifts: BridgeShiftOption[];
  prefill: ResolvedFieldLogPrefill;
  initialExistingShiftEntryCount: number;
  initialExistingShiftLatestDate: string | null;
  initialEntries: FieldLogEntryItem[];
  initialTotal: number;
  pageSize: number;
  loggedShiftCounts: Record<string, number>;
}

const ACTIVITY_LABELS: Record<FieldLogActivityType, string> = {
  canvass: "Canvass",
  phonebank: "Phonebank",
  textbank: "Textbank",
  other: "Other",
};

const ACTIVITY_BADGE_CLASSES: Record<FieldLogActivityType, string> = {
  canvass: "border-emerald-300 bg-emerald-50 text-emerald-900",
  phonebank:
    "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-primary)]",
  textbank: "border-[var(--brand-border-strong)] bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
  other: "border-neutral-300 bg-neutral-100 text-neutral-800",
};

function formatRatePct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function formatShiftOption(iso: string, timeZone: string): string {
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
    return iso.slice(0, 16);
  }
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fl-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function FieldLogClient({
  orgSlug,
  orgTimezone,
  isSuspended,
  role,
  currentUserId,
  todayDate,
  orgEvents,
  orgShifts,
  prefill,
  initialExistingShiftEntryCount,
  initialExistingShiftLatestDate,
  initialEntries,
  initialTotal,
  pageSize,
  loggedShiftCounts: initialLoggedShiftCounts,
}: FieldLogClientProps) {
  const canCreate = (role === "admin" || role === "organizer") && !isSuspended;
  const canExportCsv = role === "admin";

  // Form state
  const [activityDate, setActivityDate] = useState(prefill.activityDate);
  const [activityType, setActivityType] =
    useState<FieldLogActivityType>("canvass");
  const [volunteersAttended, setVolunteersAttended] = useState(
    prefill.volunteersAttended !== null
      ? String(prefill.volunteersAttended)
      : "0",
  );
  const [attempts, setAttempts] = useState("0");
  const [contacts, setContacts] = useState("0");
  const [supportIds, setSupportIds] = useState("0");
  const [eventId, setEventId] = useState(prefill.eventId ?? "");
  const [shiftId, setShiftId] = useState(prefill.shiftId ?? "");
  const [notes, setNotes] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey(),
  );
  const [showLogForm, setShowLogForm] = useState<boolean>(prefill.isPrefilled);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [conflictEntry, setConflictEntry] = useState<FieldLogEntryItem | null>(
    null,
  );

  const [loggedShiftCounts, setLoggedShiftCounts] = useState<
    Record<string, number>
  >(initialLoggedShiftCounts);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formFeedback, setFormFeedback] = useState<string | null>(null);

  // Table & filter state
  const [entries, setEntries] = useState<FieldLogEntryItem[]>(initialEntries);
  const [total, setTotal] = useState(initialTotal);
  const [offset, setOffset] = useState(0);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterType, setFilterType] = useState("");
  const [filterEventId, setFilterEventId] = useState("");

  const availableShifts = useMemo(() => {
    if (!eventId) return [];
    return orgShifts.filter((s) => s.event_id === eventId);
  }, [orgShifts, eventId]);

  const parsedAttempts = Number.parseInt(attempts || "0", 10);
  const parsedContacts = Number.parseInt(contacts || "0", 10);
  const parsedSupportIds = Number.parseInt(supportIds || "0", 10);

  const contactsExceedAttempts =
    Number.isFinite(parsedContacts) &&
    Number.isFinite(parsedAttempts) &&
    parsedContacts > parsedAttempts;
  const supportExceedsContacts =
    Number.isFinite(parsedSupportIds) &&
    Number.isFinite(parsedContacts) &&
    parsedSupportIds > parsedContacts;

  const selectedShiftExistingCount =
    shiftId && !editingEntryId
      ? shiftId === prefill.shiftId
        ? Math.max(
            initialExistingShiftEntryCount,
            loggedShiftCounts[shiftId] ?? 0,
          )
        : (loggedShiftCounts[shiftId] ?? 0)
      : 0;

  const exportCsvHref = useMemo(() => {
    const sp = new URLSearchParams();
    if (filterFrom) sp.set("from", filterFrom);
    if (filterTo) sp.set("to", filterTo);
    if (filterType) sp.set("activityType", filterType);
    if (filterEventId) sp.set("eventId", filterEventId);
    const qs = sp.toString();
    return `/api/orgs/${orgSlug}/field-log/export.csv${qs ? `?${qs}` : ""}`;
  }, [orgSlug, filterFrom, filterTo, filterType, filterEventId]);

  const fetchEntries = useCallback(
    async (nextOffset: number, overrides?: {
      from?: string;
      to?: string;
      activityType?: string;
      eventId?: string;
    }) => {
      setLoadingList(true);
      setListError(null);
      const sp = new URLSearchParams();
      sp.set("limit", String(pageSize));
      sp.set("offset", String(nextOffset));
      const fFrom = overrides?.from ?? filterFrom;
      const fTo = overrides?.to ?? filterTo;
      const fType = overrides?.activityType ?? filterType;
      const fEvent = overrides?.eventId ?? filterEventId;
      if (fFrom) sp.set("from", fFrom);
      if (fTo) sp.set("to", fTo);
      if (fType) sp.set("activityType", fType);
      if (fEvent) sp.set("eventId", fEvent);

      try {
        const res = await fetch(
          `/api/orgs/${orgSlug}/field-log?${sp.toString()}`,
          { cache: "no-store" },
        );
        const data = (await res.json()) as {
          error?: string;
          entries?: FieldLogEntryItem[];
          total?: number;
        };
        if (!res.ok) {
          setListError(data.error ?? "Failed to load field log entries.");
          return;
        }
        setEntries(data.entries ?? []);
        setTotal(data.total ?? 0);
        setOffset(nextOffset);
      } catch {
        setListError("Network error while loading field log entries.");
      } finally {
        setLoadingList(false);
      }
    },
    [orgSlug, pageSize, filterFrom, filterTo, filterType, filterEventId],
  );

  function resetForm() {
    setActivityDate(todayDate);
    setActivityType("canvass");
    setVolunteersAttended("0");
    setAttempts("0");
    setContacts("0");
    setSupportIds("0");
    setEventId("");
    setShiftId("");
    setNotes("");
    setEditingEntryId(null);
    setConflictEntry(null);
    setIdempotencyKey(generateIdempotencyKey());
  }

  function buildPayload() {
    return {
      activityDate: activityDate.trim(),
      activityType,
      volunteersAttended: Number.parseInt(volunteersAttended, 10),
      attempts: Number.parseInt(attempts, 10),
      contacts: Number.parseInt(contacts, 10),
      supportIds: Number.parseInt(supportIds, 10),
      notes: notes.trim(),
      eventId: eventId || null,
      shiftId: eventId && shiftId ? shiftId : null,
    };
  }

  async function submitCreate(keyOverride?: string) {
    if (!canCreate) return;
    if (contactsExceedAttempts || supportExceedsContacts) {
      setFormError(
        contactsExceedAttempts
          ? "Contacts cannot exceed attempts."
          : "Support IDs cannot exceed contacts.",
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFormFeedback(null);

    const activeKey = keyOverride ?? idempotencyKey;
    const payload = { ...buildPayload(), idempotencyKey: activeKey };

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/field-log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        code?: string;
        duplicate?: boolean;
        existing_entry?: FieldLogEntryItem;
        entry?: FieldLogEntryItem;
      };

      if (res.status === 409 && data.code === "idempotency_conflict" && data.existing_entry) {
        setConflictEntry(data.existing_entry);
        setFormError(
          "An earlier entry was already saved for this submission with different values. Choose how to proceed below.",
        );
        return;
      }

      if (!res.ok) {
        setFormError(data.error ?? "Failed to save field log entry.");
        return;
      }

      const savedShiftId = payload.shiftId;
      if (!data.duplicate && savedShiftId) {
        setLoggedShiftCounts((prev) => ({
          ...prev,
          [savedShiftId]: (prev[savedShiftId] ?? 0) + 1,
        }));
      }

      setConflictEntry(null);
      resetForm();
      setFormFeedback(
        data.duplicate
          ? "Entry was already saved (duplicate submission ignored safely)."
          : "Field log entry saved.",
      );
      await fetchEntries(0);
    } catch {
      setFormError("Network error while saving field log entry.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitPatch(targetId: string) {
    if (!canCreate) return;
    if (contactsExceedAttempts || supportExceedsContacts) {
      setFormError(
        contactsExceedAttempts
          ? "Contacts cannot exceed attempts."
          : "Support IDs cannot exceed contacts.",
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFormFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/field-log/${targetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload()),
      });
      const data = (await res.json()) as {
        error?: string;
        entry?: FieldLogEntryItem;
      };
      if (!res.ok) {
        setFormError(data.error ?? "Failed to update field log entry.");
        return;
      }

      setConflictEntry(null);
      resetForm();
      setFormFeedback("Field log entry updated.");
      await fetchEntries(offset);
    } catch {
      setFormError("Network error while updating field log entry.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (editingEntryId) {
      await submitPatch(editingEntryId);
    } else {
      await submitCreate();
    }
  }

  async function handleSaveAsNewAfterConflict() {
    const freshKey = generateIdempotencyKey();
    setIdempotencyKey(freshKey);
    setConflictEntry(null);
    await submitCreate(freshKey);
  }

  function startEdit(entry: FieldLogEntryItem) {
    setShowLogForm(true);
    setEditingEntryId(entry.id);
    setConflictEntry(null);
    setActivityDate(entry.activity_date);
    setActivityType(entry.activity_type);
    setVolunteersAttended(String(entry.volunteers_attended));
    setAttempts(String(entry.attempts));
    setContacts(String(entry.contacts));
    setSupportIds(String(entry.support_ids));
    setEventId(entry.event_id ?? "");
    setShiftId(entry.shift_id ?? "");
    setNotes(entry.notes);
    setFormError(null);
    setFormFeedback(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleDelete(entry: FieldLogEntryItem) {
    if (role !== "admin" || isSuspended) return;

    setDeletingId(entry.id);
    setListError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/field-log/${entry.id}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setListError(data.error ?? "Failed to delete entry.");
        return;
      }
      if (editingEntryId === entry.id) {
        resetForm();
      }
      await fetchEntries(offset);
    } catch {
      setListError("Network error while deleting entry.");
    } finally {
      setDeletingId(null);
    }
  }

  function handleApplyFilters(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void fetchEntries(0);
  }

  function handleClearFilters() {
    setFilterFrom("");
    setFilterTo("");
    setFilterType("");
    setFilterEventId("");
    void fetchEntries(0, { from: "", to: "", activityType: "", eventId: "" });
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Aggregate Activity Log
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--brand-ink)] sm:text-3xl">
              Field Log
            </h1>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Log shift-level attempts, contacts, support IDs, and volunteer
              attendances ({orgTimezone}, today: {todayDate}).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canCreate ? (
              <button
                type="button"
                onClick={() => {
                  if (showLogForm && editingEntryId) {
                    resetForm();
                  }
                  setShowLogForm((prev) => !prev);
                }}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
              >
                {showLogForm ? "Close Form" : "+ Log Field Activity"}
              </button>
            ) : null}
            {canExportCsv ? (
              <a
                href={exportCsvHref}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Export CSV
              </a>
            ) : null}
          </div>
        </div>
      </section>

      {/* Log Activity Form */}
      {showLogForm ? (
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[var(--brand-ink)]">
                {editingEntryId ? "Edit Field Log Entry" : "Log Activity"}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                {role === "platform_admin"
                  ? "Platform operators without an org membership have read-only access here."
                  : isSuspended
                    ? "Organization is suspended — new entries and edits are disabled."
                    : "Counts are aggregate totals. Do not include individual voter names, emails, or phone numbers in notes."}
              </p>
            </div>
            {editingEntryId ? (
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-canvas)]"
              >
                Cancel Edit
              </button>
            ) : null}
          </div>
        </div>

        <form onSubmit={handleFormSubmit} className="space-y-4 p-6">
          {prefill.isPrefilled && !editingEntryId ? (
            <div className="rounded-xl border border-[var(--brand-primary)]/25 bg-[var(--brand-surface)]/70 px-4 py-3 text-xs text-[var(--brand-ink)]">
              Pre-filled from Check-In
              {prefill.volunteersAttended !== null
                ? " — volunteer attendance is editable before saving."
                : "."}
            </div>
          ) : null}

          {selectedShiftExistingCount > 0 ? (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
            >
              <strong>Heads up:</strong>{" "}
              {selectedShiftExistingCount} field log{" "}
              {selectedShiftExistingCount === 1 ? "entry already exists" : "entries already exist"}{" "}
              for this shift
              {initialExistingShiftLatestDate && shiftId === prefill.shiftId
                ? ` (latest: ${initialExistingShiftLatestDate})`
                : ""}
              . You can still submit a new entry if you are logging a split team
              or additional packet.
            </div>
          ) : null}

          {formError ? (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
            >
              <p>{formError}</p>
              {conflictEntry ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={submitting || !canCreate}
                    onClick={() => void submitPatch(conflictEntry.id)}
                    className="min-h-[40px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    Update saved entry
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !canCreate}
                    onClick={() => void handleSaveAsNewAfterConflict()}
                    className="min-h-[40px] rounded-lg border border-red-300 bg-white px-4 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-50"
                  >
                    Save as new entry
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {formFeedback ? (
            <div
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
            >
              {formFeedback}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                htmlFor="fl-date"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Activity Date *
              </label>
              <input
                id="fl-date"
                type="date"
                required
                max={todayDate}
                disabled={!canCreate}
                value={activityDate}
                onChange={(e) => setActivityDate(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="fl-type"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Activity Type *
              </label>
              <select
                id="fl-type"
                required
                disabled={!canCreate}
                value={activityType}
                onChange={(e) =>
                  setActivityType(e.target.value as FieldLogActivityType)
                }
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              >
                {FIELD_LOG_ACTIVITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ACTIVITY_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="fl-volunteers"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Volunteer Attendances *{" "}
                {prefill.volunteersAttended !== null && !editingEntryId ? (
                  <span className="font-normal text-[var(--brand-primary)]">
                    (editable prefill)
                  </span>
                ) : null}
              </label>
              <input
                id="fl-volunteers"
                type="number"
                inputMode="numeric"
                min={0}
                max={1000000}
                step={1}
                required
                disabled={!canCreate}
                value={volunteersAttended}
                onChange={(e) => setVolunteersAttended(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="fl-attempts"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Attempts (Doors / Dials / Texts) *
              </label>
              <input
                id="fl-attempts"
                type="number"
                inputMode="numeric"
                min={0}
                max={1000000}
                step={1}
                required
                disabled={!canCreate}
                value={attempts}
                onChange={(e) => setAttempts(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="fl-contacts"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Contacts *
              </label>
              <input
                id="fl-contacts"
                type="number"
                inputMode="numeric"
                min={0}
                max={1000000}
                step={1}
                required
                disabled={!canCreate}
                value={contacts}
                onChange={(e) => setContacts(e.target.value)}
                className={`mt-1 min-h-[48px] w-full rounded-xl border bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60 ${
                  contactsExceedAttempts
                    ? "border-red-400 bg-red-50"
                    : "border-[var(--brand-border)]"
                }`}
              />
              {contactsExceedAttempts ? (
                <p className="mt-1 text-xs font-medium text-red-700">
                  Contacts cannot exceed attempts.
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="fl-support-ids"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Support IDs *
              </label>
              <input
                id="fl-support-ids"
                type="number"
                inputMode="numeric"
                min={0}
                max={1000000}
                step={1}
                required
                disabled={!canCreate}
                value={supportIds}
                onChange={(e) => setSupportIds(e.target.value)}
                className={`mt-1 min-h-[48px] w-full rounded-xl border bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60 ${
                  supportExceedsContacts
                    ? "border-red-400 bg-red-50"
                    : "border-[var(--brand-border)]"
                }`}
              />
              {supportExceedsContacts ? (
                <p className="mt-1 text-xs font-medium text-red-700">
                  Support IDs cannot exceed contacts.
                </p>
              ) : null}
            </div>

            <div className="sm:col-span-2 lg:col-span-1">
              <label
                htmlFor="fl-event"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Linked Event (optional)
              </label>
              <select
                id="fl-event"
                disabled={!canCreate}
                value={eventId}
                onChange={(e) => {
                  setEventId(e.target.value);
                  setShiftId("");
                }}
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              >
                <option value="">— No linked event —</option>
                {orgEvents.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="fl-shift"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Linked Shift (optional)
              </label>
              <select
                id="fl-shift"
                disabled={!canCreate || !eventId}
                value={shiftId}
                onChange={(e) => setShiftId(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
              >
                <option value="">
                  {eventId ? "— Event-level (no specific shift) —" : "Select an event first"}
                </option>
                {availableShifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatShiftOption(s.starts_at, orgTimezone)}
                    {s.status === "cancelled" ? " (Cancelled)" : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label
                htmlFor="fl-notes"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Notes{" "}
                <span className="font-normal text-[var(--brand-muted)]">
                  (plain text, no voter PII, max 2,000 chars)
                </span>
              </label>
              <textarea
                id="fl-notes"
                rows={2}
                maxLength={2000}
                disabled={!canCreate}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Turf 14 doors completed; rainy second hour."
                className="mt-1 w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5 text-sm disabled:opacity-60"
              />
            </div>
          </div>

          {canCreate ? (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={
                  submitting || contactsExceedAttempts || supportExceedsContacts
                }
                className="min-h-[48px] rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {submitting
                  ? "Saving..."
                  : editingEntryId
                    ? "Save Changes"
                    : "Save Field Log Entry"}
              </button>
              {!editingEntryId ? (
                <button
                  type="button"
                  onClick={resetForm}
                  className="min-h-[48px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
                >
                  Reset
                </button>
              ) : null}
            </div>
          ) : null}
        </form>
      </section>
      ) : null}

      {/* Filter Bar & Entries Table */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Logged Entries ({total.toLocaleString()})
          </h2>
        </div>

        <form
          onSubmit={handleApplyFilters}
          className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div>
            <label
              htmlFor="flt-from"
              className="block text-[11px] font-semibold text-[var(--brand-muted)]"
            >
              From
            </label>
            <input
              id="flt-from"
              type="date"
              value={filterFrom}
              onChange={(e) => setFilterFrom(e.target.value)}
              className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="flt-to"
              className="block text-[11px] font-semibold text-[var(--brand-muted)]"
            >
              To
            </label>
            <input
              id="flt-to"
              type="date"
              value={filterTo}
              onChange={(e) => setFilterTo(e.target.value)}
              className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="flt-type"
              className="block text-[11px] font-semibold text-[var(--brand-muted)]"
            >
              Type
            </label>
            <select
              id="flt-type"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All types</option>
              {FIELD_LOG_ACTIVITY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ACTIVITY_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="flt-event"
              className="block text-[11px] font-semibold text-[var(--brand-muted)]"
            >
              Event
            </label>
            <select
              id="flt-event"
              value={filterEventId}
              onChange={(e) => setFilterEventId(e.target.value)}
              className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All events</option>
              {orgEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2">
            <button
              type="submit"
              disabled={loadingList}
              className="min-h-[40px] flex-1 rounded-lg bg-[var(--brand-primary)] px-3 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              className="min-h-[40px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              Clear
            </button>
          </div>
        </form>

        {listError ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            {listError}
          </div>
        ) : null}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--brand-border)] text-xs font-semibold text-[var(--brand-muted)] uppercase">
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5">Type</th>
                <th className="px-3 py-2.5">Event / Shift</th>
                <th className="px-3 py-2.5 text-right">Vol. Att.</th>
                <th className="px-3 py-2.5 text-right">Attempts</th>
                <th className="px-3 py-2.5 text-right">Contacts</th>
                <th className="px-3 py-2.5 text-right">IDs</th>
                <th className="px-3 py-2.5 text-right">Contact %</th>
                <th className="px-3 py-2.5 text-right">ID %</th>
                <th className="px-3 py-2.5">Notes</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--brand-border)]">
              {entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    className="px-3 py-10 text-center text-sm text-[var(--brand-muted)]"
                  >
                    No field log entries match these filters yet.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const canEditRow =
                    !isSuspended &&
                    (role === "admin" ||
                      (role === "organizer" &&
                        entry.logged_by === currentUserId));
                  const canDeleteRow = !isSuspended && role === "admin";
                  return (
                    <tr key={entry.id} className="align-top">
                      <td className="px-3 py-3 font-mono text-xs whitespace-nowrap text-[var(--brand-ink)]">
                        {entry.activity_date}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${ACTIVITY_BADGE_CLASSES[entry.activity_type]}`}
                        >
                          {ACTIVITY_LABELS[entry.activity_type]}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs">
                        {entry.event_title ? (
                          <div>
                            <p className="font-semibold text-[var(--brand-ink)]">
                              {entry.event_title}
                            </p>
                            {entry.shift_starts_at ? (
                              <p className="text-[var(--brand-muted)]">
                                {formatShiftOption(
                                  entry.shift_starts_at,
                                  orgTimezone,
                                )}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-[var(--brand-muted)]">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {entry.volunteers_attended.toLocaleString()}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {entry.attempts.toLocaleString()}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {entry.contacts.toLocaleString()}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {entry.support_ids.toLocaleString()}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs text-[var(--brand-muted)]">
                        {formatRatePct(entry.contacts, entry.attempts)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs text-[var(--brand-muted)]">
                        {formatRatePct(entry.support_ids, entry.contacts)}
                      </td>
                      <td className="max-w-[200px] px-3 py-3 text-xs text-[var(--brand-muted)]">
                        <p className="line-clamp-2 break-words">
                          {entry.notes || "—"}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {canEditRow ? (
                            <button
                              type="button"
                              onClick={() => startEdit(entry)}
                              className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                            >
                              Edit
                            </button>
                          ) : null}
                          {canDeleteRow ? (
                            <InlineConfirmButton
                              label="Delete Entry"
                              confirmLabel={`Delete ${ACTIVITY_LABELS[entry.activity_type]} entry — cannot be undone`}
                              abortLabel="Keep Entry"
                              busyLabel="Deleting..."
                              busy={deletingId === entry.id}
                              onConfirm={() => handleDelete(entry)}
                            />
                          ) : null}
                          {!canEditRow && !canDeleteRow ? (
                            <span className="text-[11px] text-[var(--brand-muted)]">
                              —
                            </span>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {total > pageSize ? (
          <div className="mt-4 flex items-center justify-between border-t border-[var(--brand-border)] pt-4 text-xs text-[var(--brand-muted)]">
            <span>
              Showing {offset + 1}–{Math.min(offset + entries.length, total)} of{" "}
              {total.toLocaleString()}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={offset === 0 || loadingList}
                onClick={() => void fetchEntries(Math.max(0, offset - pageSize))}
                className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 font-semibold text-[var(--brand-ink)] disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={offset + pageSize >= total || loadingList}
                onClick={() => void fetchEntries(offset + pageSize)}
                className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 font-semibold text-[var(--brand-ink)] disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
