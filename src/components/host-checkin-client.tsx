"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { QrCodeSvg } from "@/components/qr-code-svg";
import { formatShiftTimeRange } from "@/lib/ui/format";

interface HostShift {
  shift_id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
}

interface HostRosterRow {
  rsvp_id: string;
  shift_id: string;
  first_name: string;
  last_name: string;
  status: "confirmed" | "attended" | "no_show";
}

interface HostPayload {
  host_id: string;
  org_slug: string;
  org_name: string;
  org_timezone: string;
  event_id: string;
  event_title: string;
  walkin_count: number;
  shifts: HostShift[];
  roster: HostRosterRow[];
}

export function HostCheckInClient({ token }: { token: string }) {
  const [data, setData] = useState<HostPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [selectedShiftId, setSelectedShiftId] = useState<string>("all");
  const [busyRsvpId, setBusyRsvpId] = useState<string | null>(null);

  // Walk-in drawer state
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [wiShiftId, setWiShiftId] = useState("");
  const [wiFirst, setWiFirst] = useState("");
  const [wiLast, setWiLast] = useState("");
  const [wiEmail, setWiEmail] = useState("");
  const [wiPhone, setWiPhone] = useState("");
  const [wiSubmitting, setWiSubmitting] = useState(false);
  const [wiIdemKey, setWiIdemKey] = useState("");

  const loadRoster = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/host/${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as HostPayload & { error?: string };
      if (!res.ok) {
        setError(json.error ?? "This host check-in link is unavailable.");
        setData(null);
        return;
      }
      setData(json);
      const firstActive = json.shifts.find((s) => s.status === "active");
      setWiShiftId((prev) => prev || firstActive?.shift_id || "");
    } catch {
      setError("Network error while loading the check-in roster.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    async function fetchInitial() {
      try {
        const res = await fetch(`/api/host/${encodeURIComponent(token)}`, {
          cache: "no-store",
        });
        const json = (await res.json()) as HostPayload & { error?: string };
        if (cancelled) return;
        if (!res.ok) {
          setError(json.error ?? "This host check-in link is unavailable.");
          setData(null);
          return;
        }
        setData(json);
        const firstActive = json.shifts.find((s) => s.status === "active");
        setWiShiftId((prev) => prev || firstActive?.shift_id || "");
      } catch {
        if (!cancelled) {
          setError("Network error while loading the check-in roster.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function updateAttendance(
    rsvpId: string,
    status: "confirmed" | "attended" | "no_show",
  ) {
    setBusyRsvpId(rsvpId);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/host/${encodeURIComponent(token)}/check-in`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rsvp_id: rsvpId, status }),
      });
      const json = (await res.json()) as { error?: string; status?: string };
      if (!res.ok) {
        setActionMsg(json.error ?? "Couldn't update attendance.");
        return;
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              roster: prev.roster.map((r) =>
                r.rsvp_id === rsvpId ? { ...r, status } : r,
              ),
            }
          : prev,
      );
    } catch {
      setActionMsg("Network error while updating attendance.");
    } finally {
      setBusyRsvpId(null);
    }
  }

  function openWalkIn() {
    setWiIdemKey(
      typeof crypto !== "undefined" && crypto.randomUUID
        ? `wi-${crypto.randomUUID()}`
        : `wi-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    );
    setWalkInOpen(true);
    setActionMsg(null);
  }

  async function handleWalkIn(e: FormEvent) {
    e.preventDefault();
    if (!wiShiftId) return;
    setWiSubmitting(true);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/host/${encodeURIComponent(token)}/walk-in`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shift_id: wiShiftId,
          idempotency_key: wiIdemKey,
          first_name: wiFirst,
          last_name: wiLast,
          email: wiEmail,
          phone: wiPhone.trim() ? wiPhone.trim() : null,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        rsvp_id?: string;
        shift_id?: string;
        first_name?: string;
        last_name?: string;
        status?: "attended";
        walkin_count?: number;
      };
      if (!res.ok) {
        setActionMsg(json.error ?? "Couldn't add walk-in volunteer.");
        return;
      }
      setWiFirst("");
      setWiLast("");
      setWiEmail("");
      setWiPhone("");
      setWalkInOpen(false);
      setActionMsg("Walk-in volunteer checked in!");
      await loadRoster();
    } catch {
      setActionMsg("Network error while recording walk-in.");
    } finally {
      setWiSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center text-sm text-[var(--brand-muted)]">
        Loading event check-in roster...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16 text-center">
        <div className="rounded-2xl border border-red-200 bg-white p-8 shadow-sm">
          <h1 className="text-xl font-bold text-[var(--brand-ink)]">
            Check-in link unavailable
          </h1>
          <p className="mt-2 text-sm text-[var(--brand-muted)]">
            {error ?? "This host check-in link is invalid or expired."}
          </p>
        </div>
      </div>
    );
  }

  // Strictly encode the PUBLIC event RSVP URL — NEVER the /h/[token] host link!
  const publicEventUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/${data.org_slug}/events/${data.event_id}`
      : `/${data.org_slug}/events/${data.event_id}`;

  const visibleRoster =
    selectedShiftId === "all"
      ? data.roster
      : data.roster.filter((r) => r.shift_id === selectedShiftId);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <header className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-wider text-[var(--brand-primary)] uppercase">
              {data.org_name} · Volunteer Host Check-In
            </p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {data.event_title}
            </h1>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              {visibleRoster.length} volunteer{visibleRoster.length === 1 ? "" : "s"} ·{" "}
              {data.walkin_count}/100 walk-ins recorded
            </p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <button
              type="button"
              onClick={openWalkIn}
              className="min-h-[40px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:opacity-90"
            >
              + Add Walk-In
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[40px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Print Sign-In Sheet
            </button>
          </div>
        </div>

        {data.shifts.length > 1 ? (
          <div className="mt-4 flex flex-wrap gap-2 print:hidden">
            <button
              type="button"
              onClick={() => setSelectedShiftId("all")}
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                selectedShiftId === "all"
                  ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                  : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)]"
              }`}
            >
              All shifts
            </button>
            {data.shifts.map((s) => (
              <button
                key={s.shift_id}
                type="button"
                onClick={() => setSelectedShiftId(s.shift_id)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  selectedShiftId === s.shift_id
                    ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                    : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)]"
                }`}
              >
                {formatShiftTimeRange(s.starts_at, s.ends_at, data.org_timezone)}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      {actionMsg ? (
        <p
          role="status"
          className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-3 text-sm font-medium text-[var(--brand-ink)] print:hidden"
        >
          {actionMsg}
        </p>
      ) : null}

      {walkInOpen ? (
        <form
          onSubmit={handleWalkIn}
          className="space-y-4 rounded-2xl border border-[var(--brand-primary)]/40 bg-white p-5 shadow-md print:hidden"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Add Walk-In Volunteer
            </h2>
            <button
              type="button"
              onClick={() => setWalkInOpen(false)}
              className="text-xs font-semibold text-[var(--brand-muted)] hover:underline"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="wi-shift" className="block text-xs font-semibold text-[var(--brand-ink)]">
                Shift
              </label>
              <select
                id="wi-shift"
                required
                value={wiShiftId}
                onChange={(e) => setWiShiftId(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm"
              >
                {data.shifts
                  .filter((s) => s.status === "active")
                  .map((s) => (
                    <option key={s.shift_id} value={s.shift_id}>
                      {formatShiftTimeRange(s.starts_at, s.ends_at, data.org_timezone)}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="wi-first" className="block text-xs font-semibold text-[var(--brand-ink)]">
                First name
              </label>
              <input
                id="wi-first"
                required
                value={wiFirst}
                onChange={(e) => setWiFirst(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="wi-last" className="block text-xs font-semibold text-[var(--brand-ink)]">
                Last name
              </label>
              <input
                id="wi-last"
                required
                value={wiLast}
                onChange={(e) => setWiLast(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="wi-email" className="block text-xs font-semibold text-[var(--brand-ink)]">
                Email
              </label>
              <input
                id="wi-email"
                type="email"
                required
                value={wiEmail}
                onChange={(e) => setWiEmail(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="wi-phone" className="block text-xs font-semibold text-[var(--brand-ink)]">
                Phone <span className="font-normal text-[var(--brand-muted)]">(optional)</span>
              </label>
              <input
                id="wi-phone"
                type="tel"
                value={wiPhone}
                onChange={(e) => setWiPhone(e.target.value)}
                placeholder="+12025550123"
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={wiSubmitting}
            className="min-h-[44px] w-full rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white disabled:opacity-60"
          >
            {wiSubmitting ? "Checking in..." : "Check In Walk-In"}
          </button>
        </form>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm lg:col-span-8">
          <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-5 py-3">
            <h2 className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Volunteer Roster
            </h2>
          </div>
          {visibleRoster.length === 0 ? (
            <p className="p-6 text-sm text-[var(--brand-muted)]">
              No volunteers signed up yet for this shift.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--brand-border)]">
              {visibleRoster.map((row) => (
                <li
                  key={row.rsvp_id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                >
                  <div>
                    <p className="text-sm font-semibold text-[var(--brand-ink)]">
                      {row.first_name} {row.last_name}
                    </p>
                    <p className="hidden text-xs text-[var(--brand-muted)] print:block">
                      Status: {row.status}
                    </p>
                  </div>
                  <div className="flex gap-1.5 print:hidden">
                    {(["confirmed", "attended", "no_show"] as const).map((st) => {
                      const active = row.status === st;
                      const label =
                        st === "confirmed"
                          ? "Confirmed"
                          : st === "attended"
                            ? "Attended"
                            : "No-Show";
                      return (
                        <button
                          key={st}
                          type="button"
                          disabled={busyRsvpId === row.rsvp_id}
                          onClick={() => void updateAttendance(row.rsvp_id, st)}
                          className={`min-h-[34px] rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
                            active
                              ? st === "attended"
                                ? "border-emerald-700 bg-emerald-700 text-white"
                                : st === "no_show"
                                  ? "border-amber-700 bg-amber-700 text-white"
                                  : "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                              : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {/* Extra blank lines for print sign-in sheet */}
          <div className="hidden border-t border-[var(--brand-border)] p-5 print:block">
            <p className="mb-3 text-xs font-bold tracking-wider uppercase">
              Walk-In Sign-In
            </p>
            {[1, 2, 3, 4, 5].map((n) => (
              <div
                key={n}
                className="flex gap-4 border-b border-dashed border-neutral-400 py-4 text-xs text-neutral-600"
              >
                <span className="w-40">Name:</span>
                <span className="flex-1">Email:</span>
                <span className="w-32">Phone:</span>
              </div>
            ))}
          </div>
        </section>

        <aside className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 text-center shadow-sm lg:col-span-4">
          <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Public Event QR Code
          </p>
          <p className="mt-1 text-xs text-[var(--brand-muted)]">
            Have walk-in volunteers scan to open the public RSVP page.
          </p>
          <div className="mt-4 inline-flex rounded-xl border border-[var(--brand-border)] bg-white p-2">
            <QrCodeSvg
              value={publicEventUrl}
              size={168}
              label={`QR code for ${data.event_title} public RSVP page`}
            />
          </div>
          <p className="mt-2 break-all text-[11px] text-[var(--brand-muted)]">
            {publicEventUrl}
          </p>
        </aside>
      </div>
    </div>
  );
}
