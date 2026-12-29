"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatActivityStatusLabel,
  formatPipelineStageLabel,
  formatSessionStatusLabel,
  formatShiftTimeRange,
  pluralize,
} from "@/lib/ui/format";
import {
  CALL_DISPOSITIONS,
  type CallDisposition,
  type CallMode,
  type CallSessionStatus,
} from "@/lib/validation/calling";

export interface SessionSummaryShape {
  session_id: string;
  session_type: string;
  status: string;
  queue: {
    pending: number;
    leased: number;
    completed: number;
    skipped: number;
    dnc_suppressed: number;
    total: number;
  };
  total_attempts: number;
  dispositions: Record<string, number>;
  rsvps_booked: number | null;
  total_pledged_cents: number | null;
}

interface ClaimedPayload {
  item: {
    id: string;
    person_id: string;
    attempt_count: number;
    lease_expires_at: string | null;
  } | null;
  person: {
    id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    tel_href: string | null;
    notes: string;
    ward_precinct: string | null;
    preferred_language: string | null;
    pipeline_stage: string | null;
    preferred_contact_method: string | null;
  } | null;
  script: {
    id: string;
    title: string;
    current_version_number: number;
    current_version: { body: string } | null;
  } | null;
  recent_calls: Array<{
    id: string;
    session_type: string;
    disposition: string;
    notes: string;
    pledge_amount_cents: number | null;
    created_at: string;
  }>;
  recent_activities: Array<{
    id: string;
    activity_type: string;
    status: string;
    occurred_on: string;
    title: string;
    amount_cents: number | null;
  }>;
  target_event: {
    id: string;
    title: string;
  } | null;
  available_shifts: Array<{
    id: string;
    starts_at: string;
    ends_at: string;
    capacity: number | null;
    taken_spots: number;
    remaining_spots: number | null;
    already_rsvped: boolean;
  }>;
  external_donate_url: string | null;
}

interface LiveCallClientProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  canWrite: boolean;
  session: {
    id: string;
    session_type: CallMode;
    title: string;
    status: CallSessionStatus;
    max_attempts: number;
    target_event_id: string | null;
  };
  initialSummary: SessionSummaryShape;
}

const DISPOSITION_LABELS: Record<CallDisposition, string> = {
  answered_positive: "Answered — Positive",
  answered_neutral: "Answered — Neutral",
  answered_declined: "Answered — Declined",
  left_voicemail: "Left Voicemail",
  no_answer: "No Answer",
  callback: "Callback Requested",
  wrong_number: "Wrong Number",
  do_not_call: "Do Not Call",
};

const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function makeUuid(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function LiveCallClient({
  orgSlug,
  orgTimezone,
  isSuspended,
  isReadOnlyPlatformAdmin,
  canWrite,
  session,
  initialSummary,
}: LiveCallClientProps) {
  const [summary, setSummary] = useState<SessionSummaryShape>(initialSummary);
  const [claimed, setClaimed] = useState<ClaimedPayload | null>(null);
  const [loadingClaim, setLoadingClaim] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [banner, setBanner] = useState<{
    kind: "error" | "warning" | "success" | "lease_lost" | "dnc_suppressed";
    text: string;
  } | null>(null);

  const [disposition, setDisposition] = useState<CallDisposition | null>(null);
  const [notes, setNotes] = useState("");
  const [callbackAt, setCallbackAt] = useState("");
  const [selectedShiftId, setSelectedShiftId] = useState("");
  const [pledgeDollars, setPledgeDollars] = useState("");
  const [saving, setSaving] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [copiedDonate, setCopiedDonate] = useState(false);

  const idempotencyKeyRef = useRef<string>(makeUuid());
  const didAutoClaimRef = useRef(false);

  function rotateIdempotencyKey() {
    idempotencyKeyRef.current = makeUuid();
  }

  function resetFormForNewClaim() {
    setDisposition(null);
    setNotes("");
    setCallbackAt("");
    setSelectedShiftId("");
    setPledgeDollars("");
    setCopiedDonate(false);
    rotateIdempotencyKey();
  }

  const refreshSummary = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${session.id}`,
      );
      if (res.ok) {
        const data = (await res.json()) as { summary?: SessionSummaryShape };
        if (data.summary) setSummary(data.summary);
      }
    } catch {
      // Ignore summary refresh failures.
    }
  }, [orgSlug, session.id]);

  const claimNext = useCallback(async () => {
    if (!canWrite || session.status !== "active") return;
    setLoadingClaim(true);
    setExhausted(false);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${session.id}/claim`,
        { method: "POST" },
      );
      const data = (await res.json()) as ClaimedPayload & { error?: string };
      if (!res.ok) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to claim next call.",
        });
        return;
      }
      if (!data.item || !data.person) {
        setClaimed(null);
        setExhausted(true);
        return;
      }
      setClaimed(data);
      resetFormForNewClaim();
    } catch {
      setBanner({
        kind: "error",
        text: "Network error while claiming next call.",
      });
    } finally {
      setLoadingClaim(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canWrite, orgSlug, session.id, session.status]);

  useEffect(() => {
    if (canWrite && session.status === "active" && !didAutoClaimRef.current) {
      didAutoClaimRef.current = true;
      void claimNext();
    }
  }, [canWrite, session.status, claimNext]);

  // 5-minute lease heartbeat while a queue item is actively leased
  const activeItemId = claimed?.item?.id ?? null;
  useEffect(() => {
    if (!activeItemId || !canWrite || session.status !== "active") {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(
          `/api/orgs/${orgSlug}/calling/queue-items/${activeItemId}/heartbeat`,
          { method: "POST" },
        );
        if (res.status === 409) {
          const data = (await res.json()) as { code?: string; error?: string };
          setClaimed(null);
          if (data.code === "dnc_suppressed") {
            setBanner({
              kind: "dnc_suppressed",
              text: "This supporter was marked Do Not Call / Do Not Contact and removed from your screen.",
            });
          } else {
            setBanner({
              kind: "lease_lost",
              text: data.error ?? "Your call lease expired or was reassigned.",
            });
          }
        }
      } catch {
        // Silent transient network failure; next heartbeat or submit handles state.
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activeItemId, canWrite, orgSlug, session.status]);

  async function handleRelease() {
    if (!activeItemId || !canWrite) return;
    setReleasing(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/queue-items/${activeItemId}/release`,
        { method: "POST" },
      );
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to release call.",
        });
        return;
      }
      setClaimed(null);
      setBanner({
        kind: "success",
        text: "Call released back to the queue.",
      });
      await refreshSummary();
    } catch {
      setBanner({ kind: "error", text: "Network error releasing call." });
    } finally {
      setReleasing(false);
    }
  }

  async function handleCopyDonateUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedDonate(true);
      window.setTimeout(() => setCopiedDonate(false), 2000);
    } catch {
      setBanner({ kind: "error", text: "Could not copy donate link." });
    }
  }

  async function handleSaveResult() {
    if (!activeItemId || !disposition || !canWrite) return;
    setBanner(null);

    let pledgeCents: number | null = null;
    if (session.session_type === "call_time" && pledgeDollars.trim() !== "") {
      const parsedDollars = Number(pledgeDollars);
      if (!Number.isFinite(parsedDollars) || parsedDollars <= 0) {
        setBanner({
          kind: "error",
          text: "Enter a valid positive pledge amount.",
        });
        return;
      }
      pledgeCents = Math.round(parsedDollars * 100);
    }

    let callbackIso: string | null = null;
    if (disposition === "callback") {
      if (!callbackAt) {
        setBanner({
          kind: "error",
          text: "Choose a callback date and time.",
        });
        return;
      }
      const dt = new Date(callbackAt);
      if (Number.isNaN(dt.getTime())) {
        setBanner({ kind: "error", text: "Invalid callback date/time." });
        return;
      }
      callbackIso = dt.toISOString();
    }

    setSaving(true);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/queue-items/${activeItemId}/result`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            idempotency_key: idempotencyKeyRef.current,
            disposition,
            notes,
            callback_at: callbackIso,
            pledge_amount_cents: pledgeCents,
            rsvp_shift_id:
              session.session_type === "volunteer_recruitment" && selectedShiftId
                ? selectedShiftId
                : null,
          }),
        },
      );
      const data = (await res.json()) as {
        code?: string;
        error?: string;
        status?: "recorded" | "duplicate";
      };

      if (!res.ok) {
        if (data.code === "shift_full") {
          // Preserve active lease! Clear selected shift & rotate key so caller can pick another shift.
          setSelectedShiftId("");
          rotateIdempotencyKey();
          setBanner({
            kind: "warning",
            text: "That shift just filled up. Your call lease is preserved — pick another shift or save without an RSVP.",
          });
          return;
        }
        if (data.code === "lease_lost") {
          setClaimed(null);
          setBanner({
            kind: "lease_lost",
            text: "Your call lease expired or was reassigned before saving.",
          });
          return;
        }
        if (data.code === "dnc_suppressed") {
          setClaimed(null);
          setBanner({
            kind: "dnc_suppressed",
            text: "This supporter was marked Do Not Call / Do Not Contact.",
          });
          return;
        }
        if (data.code === "idempotency_conflict") {
          rotateIdempotencyKey();
          setBanner({
            kind: "error",
            text: "Idempotency key conflict — please submit again.",
          });
          return;
        }
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to save call result.",
        });
        return;
      }

      setBanner({
        kind: "success",
        text: "Call result saved. Loading next call…",
      });
      await refreshSummary();
      await claimNext();
    } catch {
      // Keep the EXACT same idempotencyKeyRef so clicking Save retries safely!
      setBanner({
        kind: "error",
        text: "Network error — click Save again to retry safely without duplicating.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href={`/app/${orgSlug}/calling`}
            className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          >
            ← Back to Calling Hub
          </Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
            {session.title}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
            {session.session_type === "volunteer_recruitment"
              ? "Volunteer Recruitment"
              : "Candidate Call Time"}{" "}
            · Pending: <strong>{summary.queue.pending}</strong> · Completed:{" "}
            <strong>{summary.queue.completed}</strong> · Attempts:{" "}
            <strong>{summary.total_attempts}</strong>
            {session.session_type === "volunteer_recruitment" &&
            summary.rsvps_booked !== null
              ? ` · Shifts booked: ${summary.rsvps_booked}`
              : ""}
            {session.session_type === "call_time" &&
            summary.total_pledged_cents !== null
              ? ` · Pledged: ${formatCurrency(summary.total_pledged_cents)}`
              : ""}
          </p>
        </div>
      </div>

      {isSuspended ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          This workspace is suspended. Live calling is disabled.
        </div>
      ) : isReadOnlyPlatformAdmin ? (
        <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]">
          Viewing in read-only Platform Admin mode — live call claiming is disabled.
        </div>
      ) : session.status !== "active" ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          This session is currently <strong>{formatSessionStatusLabel(session.status)}</strong>. Activate it from the Calling Hub to claim calls.
        </div>
      ) : null}

      {banner ? (
        <div
          role={
            banner.kind === "error" ||
            banner.kind === "lease_lost" ||
            banner.kind === "dnc_suppressed"
              ? "alert"
              : "status"
          }
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            banner.kind === "error" ||
            banner.kind === "lease_lost" ||
            banner.kind === "dnc_suppressed"
              ? "border-red-200 bg-red-50 text-red-900"
              : banner.kind === "warning"
                ? "border-amber-300 bg-amber-50 text-amber-950"
                : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          <span>{banner.text}</span>
          {(banner.kind === "lease_lost" ||
            banner.kind === "dnc_suppressed") &&
          canWrite &&
          session.status === "active" ? (
            <button
              type="button"
              onClick={() => {
                setBanner(null);
                void claimNext();
              }}
              className="min-h-[34px] rounded-lg bg-[var(--brand-primary)] px-3 text-xs font-semibold text-white"
            >
              Claim Next Call
            </button>
          ) : null}
        </div>
      ) : null}

      {loadingClaim ? (
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center text-sm text-[var(--brand-muted)] shadow-sm">
          Claiming next eligible supporter…
        </div>
      ) : exhausted ? (
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center shadow-sm">
          <h2 className="text-lg font-bold text-[var(--brand-ink)]">
            Queue complete for now
          </h2>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            No eligible contacts are available to claim in this session right now.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => void claimNext()}
              className="min-h-[40px] rounded-xl border border-[var(--brand-border)] px-4 text-sm font-semibold hover:bg-[var(--brand-surface)]"
            >
              Check Again
            </button>
            <Link
              href={`/app/${orgSlug}/calling`}
              className="inline-flex min-h-[40px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white"
            >
              Back to Calling Hub
            </Link>
          </div>
        </div>
      ) : claimed?.person && claimed.item ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left: Supporter & Script */}
          <div className="space-y-5 lg:col-span-2">
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold text-[var(--brand-ink)]">
                    {claimed.person.first_name} {claimed.person.last_name}
                  </h2>
                  <p className="mt-0.5 text-sm text-[var(--brand-muted)]">
                    {claimed.person.phone ?? "No phone"} ·{" "}
                    {claimed.person.email}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                    {claimed.person.ward_precinct ? (
                      <span className="rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 font-semibold text-[var(--brand-ink)]">
                        {claimed.person.ward_precinct}
                      </span>
                    ) : null}
                    {claimed.person.preferred_language ? (
                      <span className="rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 font-semibold text-[var(--brand-ink)]">
                        Lang: {claimed.person.preferred_language}
                      </span>
                    ) : null}
                    {claimed.person.pipeline_stage ? (
                      <span className="rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 font-semibold text-[var(--brand-primary)]">
                        {formatPipelineStageLabel(claimed.person.pipeline_stage)}
                      </span>
                    ) : null}
                    <span className="rounded-full border border-[var(--brand-border)] px-2.5 py-0.5 font-mono text-[var(--brand-muted)]">
                      Attempt {claimed.item.attempt_count + 1} /{" "}
                      {session.max_attempts}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {claimed.person.tel_href ? (
                    <a
                      href={claimed.person.tel_href}
                      className="inline-flex min-h-[48px] items-center rounded-xl bg-[var(--brand-accent)] px-5 text-sm font-bold text-white shadow-sm hover:opacity-95"
                    >
                      Call {claimed.person.phone}
                    </a>
                  ) : (
                    <span className="inline-flex min-h-[48px] items-center rounded-xl border border-amber-300 bg-amber-50 px-4 text-xs font-semibold text-amber-950">
                      No callable phone link
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={releasing || saving}
                    onClick={() => void handleRelease()}
                    className="min-h-[48px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                  >
                    {releasing ? "Releasing..." : "Release"}
                  </button>
                </div>
              </div>

              {claimed.person.notes ? (
                <div className="mt-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-xs text-[var(--brand-ink)]">
                  <p className="font-bold text-[var(--brand-muted)] uppercase">
                    CRM Notes
                  </p>
                  <p className="mt-1 whitespace-pre-wrap">
                    {claimed.person.notes}
                  </p>
                </div>
              ) : null}
            </section>

            {claimed.script?.current_version ? (
              <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold tracking-wide text-[var(--brand-muted)] uppercase">
                    Script: {claimed.script.title}
                  </h3>
                  <span className="font-mono text-xs font-bold text-[var(--brand-primary)]">
                    v{claimed.script.current_version_number}
                  </span>
                </div>
                <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed text-[var(--brand-ink)]">
                  {claimed.script.current_version.body}
                </p>
              </section>
            ) : null}

            {/* Recent history context */}
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
              <h3 className="text-sm font-bold tracking-wide text-[var(--brand-muted)] uppercase">
                Recent Calls &amp; Activity
              </h3>
              {claimed.recent_calls.length === 0 &&
              claimed.recent_activities.length === 0 ? (
                <p className="mt-2 text-xs text-[var(--brand-muted)]">
                  No prior calls or logged activities for this supporter.
                </p>
              ) : (
                <ul className="mt-3 space-y-2 text-xs">
                  {claimed.recent_calls.map((c) => (
                    <li
                      key={c.id}
                      className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2"
                    >
                      <span className="font-bold text-[var(--brand-primary)]">
                        {DISPOSITION_LABELS[c.disposition as CallDisposition] ??
                          c.disposition}
                      </span>{" "}
                      <span className="text-[var(--brand-muted)]">
                        · {new Date(c.created_at).toLocaleDateString()}
                      </span>
                      {c.pledge_amount_cents ? (
                        <span className="font-semibold text-[var(--brand-accent)]">
                          {" "}
                          · {formatCurrency(c.pledge_amount_cents)}
                        </span>
                      ) : null}
                      {c.notes ? (
                        <p className="mt-0.5 text-[var(--brand-ink)]">
                          {c.notes}
                        </p>
                      ) : null}
                    </li>
                  ))}
                  {claimed.recent_activities.map((a) => (
                    <li
                      key={a.id}
                      className="rounded-lg border border-[var(--brand-border)] px-3 py-2"
                    >
                      <span className="font-semibold text-[var(--brand-ink)]">
                        {a.title}
                      </span>{" "}
                      <span className="text-[var(--brand-muted)]">
                        · {a.occurred_on} ({formatActivityStatusLabel(a.status)})
                      </span>
                      {a.amount_cents ? (
                        <span className="font-semibold text-[var(--brand-accent)]">
                          {" "}
                          · {formatCurrency(a.amount_cents)}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Right: Disposition & Action Form */}
          <aside className="space-y-4">
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
              <h3 className="text-base font-bold text-[var(--brand-ink)]">
                Log Call Result
              </h3>

              <div className="mt-3 grid grid-cols-1 gap-2">
                {CALL_DISPOSITIONS.map((d) => {
                  const selected = disposition === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setDisposition(d);
                        if (d !== "callback") setCallbackAt("");
                        rotateIdempotencyKey();
                      }}
                      className={`min-h-[42px] rounded-xl border px-3 text-left text-sm font-semibold transition-colors ${
                        selected
                          ? d === "do_not_call"
                            ? "border-red-600 bg-red-600 text-white"
                            : "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                          : d === "do_not_call"
                            ? "border-red-200 bg-red-50 text-red-900 hover:bg-red-100"
                            : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                      }`}
                    >
                      {DISPOSITION_LABELS[d]}
                    </button>
                  );
                })}
              </div>

              {disposition === "callback" ? (
                <div className="mt-4">
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Callback Date &amp; Time (next 30 days)
                  </label>
                  <input
                    type="datetime-local"
                    value={callbackAt}
                    onChange={(e) => {
                      setCallbackAt(e.target.value);
                      rotateIdempotencyKey();
                    }}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-sm"
                  />
                </div>
              ) : null}

              {session.session_type === "volunteer_recruitment" &&
              claimed.available_shifts.length > 0 ? (
                <div className="mt-4 space-y-2">
                  <p className="text-xs font-bold text-[var(--brand-ink)]">
                    Optional inline RSVP — {claimed.target_event?.title}
                  </p>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--brand-border)] px-2.5 py-2 text-xs">
                    <input
                      type="radio"
                      name="rsvp_shift"
                      checked={selectedShiftId === ""}
                      onChange={() => {
                        setSelectedShiftId("");
                        rotateIdempotencyKey();
                      }}
                    />
                    No shift RSVP
                  </label>
                  {claimed.available_shifts.map((sh) => {
                    const isFull =
                      sh.remaining_spots !== null &&
                      sh.remaining_spots <= 0 &&
                      !sh.already_rsvped;
                    return (
                      <label
                        key={sh.id}
                        className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                          isFull
                            ? "border-neutral-300 bg-neutral-100 text-neutral-700"
                            : selectedShiftId === sh.id
                              ? "border-[var(--brand-primary)] bg-[var(--brand-surface)]"
                              : "border-[var(--brand-border)]"
                        }`}
                      >
                        <input
                          type="radio"
                          name="rsvp_shift"
                          disabled={isFull}
                          checked={selectedShiftId === sh.id}
                          onChange={() => {
                            setSelectedShiftId(sh.id);
                            rotateIdempotencyKey();
                          }}
                          className="mt-0.5"
                        />
                        <span>
                          <strong className="block text-[var(--brand-ink)]">
                            {formatShiftTimeRange(
                              sh.starts_at,
                              sh.ends_at,
                              orgTimezone,
                            )}
                          </strong>
                          <span>
                            {sh.already_rsvped
                              ? "Already RSVPed"
                              : sh.remaining_spots === null
                                ? "Unlimited spots"
                                : isFull
                                  ? "Full"
                                  : `${sh.remaining_spots} ${pluralize(sh.remaining_spots, "spot")} left`}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : null}

              {session.session_type === "call_time" ? (
                <div className="mt-4 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                      Pledge Amount (USD, optional)
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      placeholder="250.00"
                      value={pledgeDollars}
                      onChange={(e) => {
                        setPledgeDollars(e.target.value);
                        rotateIdempotencyKey();
                      }}
                      className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                    />
                  </div>
                  {claimed.external_donate_url ? (
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyDonateUrl(claimed.external_donate_url!)
                      }
                      className="min-h-[38px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
                    >
                      {copiedDonate ? "Donate Link Copied!" : "Copy Donate Link"}
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-4">
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Call Notes (optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    rotateIdempotencyKey();
                  }}
                  placeholder="Context, follow-up details…"
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
                />
              </div>

              <button
                type="button"
                disabled={!disposition || saving}
                onClick={() => void handleSaveResult()}
                className="mt-4 min-h-[46px] w-full rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-bold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save Result & Next Call"}
              </button>
            </section>
          </aside>
        </div>
      ) : canWrite && session.status === "active" ? (
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center shadow-sm">
          <button
            type="button"
            onClick={() => {
              setBanner(null);
              void claimNext();
            }}
            className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-bold text-white hover:bg-[var(--brand-primary-hover)]"
          >
            Claim Next Call
          </button>
        </div>
      ) : null}
    </div>
  );
}
