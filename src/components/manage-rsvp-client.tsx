"use client";

import { useState } from "react";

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
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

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
      setFeedback("Shift cancelled.");
      await refresh();
    } catch {
      setError("Network error while cancelling shift.");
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
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {feedback ? (
        <p role="status" className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]">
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

          return (
            <li
              key={shift.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--brand-border)] bg-white p-4"
            >
              <label className="flex flex-1 items-start gap-3">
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
                  className="mt-1 h-4 w-4"
                />
                <div>
                  <p className="text-sm font-semibold text-[var(--brand-ink)]">
                    {new Date(shift.starts_at).toLocaleString("en-US", {
                      timeZone: orgTimezone,
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}{" "}
                    –{" "}
                    {new Date(shift.ends_at).toLocaleTimeString("en-US", {
                      timeZone: orgTimezone,
                      timeStyle: "short",
                    })}
                  </p>
                  <p className="text-xs text-[var(--brand-muted)]">
                    {rsvp ? `Status: ${rsvp.status}` : isFull ? "Shift full" : "Available"}
                    {isCancelled ? " · Shift cancelled" : ""}
                  </p>
                </div>
              </label>

              {rsvp?.status === "confirmed" ? (
                <button
                  type="button"
                  disabled={busy === `cancel:${shift.id}`}
                  onClick={() => handleCancelShift(shift.id)}
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 disabled:opacity-50"
                >
                  Cancel Shift
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>

      {eventStatus === "published" ? (
        <button
          type="button"
          disabled={busy === "save" || selectedShiftIds.length === 0}
          onClick={handleSaveChanges}
          className="rounded-lg px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          style={{ backgroundColor: brandColor }}
        >
          {busy === "save" ? "Saving..." : "Update My Shifts"}
        </button>
      ) : null}
    </div>
  );
}
