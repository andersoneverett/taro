"use client";

import { useMemo, useState } from "react";
import { formatShiftTimeRange, getContrastInk } from "@/lib/ui/format";

interface ManageShift {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  taken_spots: number;
}

interface ManageRsvp {
  id: string;
  shift_id: string;
  status: string;
}

interface ManageRsvpClientProps {
  token: string;
  orgTimezone: string;
  brandColor: string;
  eventStatus: string;
  shifts: ManageShift[];
  initialRsvps: ManageRsvp[];
}

const RSVP_BADGE: Record<string, { label: string; className: string }> = {
  confirmed: {
    label: "Confirmed",
    className:
      "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-primary)]",
  },
  attended: {
    label: "Attended",
    className: "border-emerald-300 bg-emerald-100 text-emerald-900",
  },
  no_show: {
    label: "No-Show",
    className: "border-amber-300 bg-amber-100 text-amber-950",
  },
  cancelled: {
    label: "Canceled",
    className: "border-neutral-300 bg-neutral-100 text-neutral-700",
  },
};

export function ManageRsvpClient({
  token,
  orgTimezone,
  brandColor,
  eventStatus,
  shifts,
  initialRsvps,
}: ManageRsvpClientProps) {
  const [rsvps, setRsvps] = useState<ManageRsvp[]>(initialRsvps);
  const [selectedShiftIds, setSelectedShiftIds] = useState<string[]>(
    initialRsvps.map((r) => r.shift_id),
  );
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const buttonInk = getContrastInk(brandColor);

  const hasUnsavedChanges = useMemo(() => {
    const initialSet = new Set(rsvps.map((r) => r.shift_id));
    if (initialSet.size !== selectedShiftIds.length) {
      return true;
    }
    return selectedShiftIds.some((id) => !initialSet.has(id));
  }, [rsvps, selectedShiftIds]);

  async function refresh() {
    const res = await fetch(`/api/manage/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { rsvps: ManageRsvp[] };
      setRsvps(data.rsvps);
      setSelectedShiftIds(data.rsvps.map((r) => r.shift_id));
    }
  }

  async function handleCancelShift(shiftId: string) {
    setBusy(`cancel:${shiftId}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/manage/${encodeURIComponent(token)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shift_id: shiftId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to cancel shift.");
        return;
      }
      setConfirmCancelId(null);
      setFeedback("Shift canceled. A confirmation email is on its way.");
      await refresh();
    } catch {
      setError("Network error while canceling shift.");
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveChanges() {
    setBusy("save");
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/manage/${encodeURIComponent(token)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_shift_ids: selectedShiftIds }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to update shifts.");
        return;
      }
      setFeedback("Your shifts have been updated.");
      await refresh();
    } catch {
      setError("Network error while updating shifts.");
    } finally {
      setBusy(null);
    }
  }

  const rsvpByShift = new Map(rsvps.map((r) => [r.shift_id, r]));

  return (
    <div className="space-y-5">
      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </p>
      ) : null}
      {feedback ? (
        <p
          role="status"
          className="rounded-xl border border-[var(--brand-accent)]/35 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          {feedback}
        </p>
      ) : null}

      <ul className="space-y-3">
        {shifts.map((shift) => {
          const rsvp = rsvpByShift.get(shift.id);
          const isChecked = selectedShiftIds.includes(shift.id);
          const isLockedStatus = rsvp && rsvp.status !== "confirmed";
          const isCancelled = shift.status !== "active";
          const isFull =
            !rsvp &&
            shift.capacity !== null &&
            shift.taken_spots >= shift.capacity;
          const disabled =
            eventStatus !== "published" || isLockedStatus || isCancelled || isFull;
          const badge = rsvp ? RSVP_BADGE[rsvp.status] : null;
          const remaining =
            shift.capacity !== null
              ? Math.max(0, shift.capacity - shift.taken_spots)
              : null;

          return (
            <li
              key={shift.id}
              className={`flex flex-col gap-3 rounded-xl border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                disabled && !rsvp
                  ? "border-neutral-200 bg-neutral-50 opacity-75"
                  : isChecked
                    ? "border-[var(--brand-primary)] bg-[var(--brand-surface)]"
                    : "border-[var(--brand-border)] bg-white"
              }`}
            >
              <label
                className={`flex flex-1 items-start gap-3 ${
                  disabled ? "cursor-not-allowed" : "cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={isChecked}
                  onChange={() =>
                    setSelectedShiftIds((prev) =>
                      prev.includes(shift.id)
                        ? prev.filter((id) => id !== shift.id)
                        : [...prev, shift.id],
                    )
                  }
                  className="sr-only"
                />
                <span
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-bold ${
                    isChecked
                      ? "border-transparent"
                      : "border-[var(--brand-border)] bg-white text-transparent"
                  }`}
                  style={
                    isChecked
                      ? { backgroundColor: brandColor, color: buttonInk }
                      : undefined
                  }
                  aria-hidden="true"
                >
                  ✓
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--brand-ink)]">
                    {formatShiftTimeRange(
                      shift.starts_at,
                      shift.ends_at,
                      orgTimezone,
                    )}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {badge ? (
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    ) : isFull ? (
                      <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-800">
                        Shift full
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                        {remaining !== null
                          ? `${remaining} spot${remaining === 1 ? "" : "s"} left`
                          : "Available"}
                      </span>
                    )}
                    {isCancelled ? (
                      <span className="inline-flex rounded-full bg-neutral-200 px-2.5 py-0.5 text-xs font-semibold text-neutral-700">
                        Shift canceled
                      </span>
                    ) : null}
                  </div>
                </div>
              </label>

              {rsvp?.status === "confirmed" ? (
                confirmCancelId === shift.id ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busy === `cancel:${shift.id}`}
                      onClick={() => handleCancelShift(shift.id)}
                      className="min-h-[40px] rounded-lg bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                    >
                      {busy === `cancel:${shift.id}`
                        ? "Canceling..."
                        : "Cancel Shift — emails confirmation"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmCancelId(null)}
                      className="min-h-[40px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-ink)]"
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy === `cancel:${shift.id}`}
                    onClick={() => setConfirmCancelId(shift.id)}
                    className="min-h-[40px] shrink-0 rounded-lg border border-red-200 bg-red-50 px-3.5 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
                  >
                    Cancel Shift
                  </button>
                )
              ) : null}
            </li>
          );
        })}
      </ul>

      {eventStatus === "published" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
          <p className="text-xs text-[var(--brand-muted)]">
            {hasUnsavedChanges
              ? "You have unsaved shift selection changes."
              : `${selectedShiftIds.length} shift${selectedShiftIds.length === 1 ? "" : "s"} selected.`}
          </p>
          <button
            type="button"
            disabled={busy === "save" || selectedShiftIds.length === 0}
            onClick={handleSaveChanges}
            className="min-h-[44px] rounded-xl px-5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-92 disabled:opacity-50"
            style={{ backgroundColor: brandColor, color: buttonInk }}
          >
            {busy === "save" ? "Saving..." : "Update My Shifts"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
