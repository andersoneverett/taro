"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QrCodeSvg } from "@/components/qr-code-svg";
import {
  BobaCelebrationBurst,
  ProgressPearls,
  TaroEmptyState,
} from "@/components/taro-pizzazz";
import {
  buildFollowUpTextTemplate,
  buildSmsHref,
  clearCallDraft,
  detectUnresolvedPlaceholders,
  readCallDraft,
  renderScriptTemplate,
  writeCallDraft,
} from "@/lib/calling/script-utils";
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

interface SessionRecapShape {
  session_id: string;
  status: string;
  released_count?: number;
  total_calls?: number;
  answered_count?: number;
  rsvps_booked?: number | null;
  pledges_cents?: number | null;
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
    do_not_call?: boolean;
    do_not_contact?: boolean;
    bad_phone?: boolean;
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
  orgName?: string;
  callerName?: string;
  orgTimezone: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  canWrite: boolean;
  canAccessFinancials?: boolean;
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

const PLEDGE_PRESETS = ["25", "50", "100", "250"] as const;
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
  orgName = "our campaign",
  callerName = "a volunteer",
  orgTimezone,
  isSuspended,
  isReadOnlyPlatformAdmin,
  canWrite,
  canAccessFinancials = false,
  session,
  initialSummary,
}: LiveCallClientProps) {
  const [summary, setSummary] = useState<SessionSummaryShape>(initialSummary);
  const [sessionStatus, setSessionStatus] = useState<CallSessionStatus>(
    session.status,
  );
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
  const [resuming, setResuming] = useState(false);
  const [confirmEndSession, setConfirmEndSession] = useState(false);
  const [endingStatus, setEndingStatus] = useState<"completed" | "paused" | null>(
    null,
  );
  const [recap, setRecap] = useState<SessionRecapShape | null>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  // Dialer & helper UI state
  const [dialerMode, setDialerMode] = useState<"tel" | "gvoice">("tel");
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedDonate, setCopiedDonate] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [showMobileQr, setShowMobileQr] = useState(false);
  const [showTextQr, setShowTextQr] = useState(false);
  const [celebrateBurst, setCelebrateBurst] = useState(false);
  const [companionUrl, setCompanionUrl] = useState(
    `/app/${orgSlug}/calling/${session.id}?mobile=1`,
  );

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
    setCopiedPhone(false);
    setCopiedText(false);
    setShowTextQr(false);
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
    if (!canWrite || sessionStatus !== "active") return;
    setLoadingClaim(true);
    setExhausted(false);
    setBanner(null);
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
      const savedDraft = readCallDraft(session.id, data.item.id);
      if (savedDraft) {
        setDisposition(savedDraft.disposition);
        setNotes(savedDraft.notes);
        setCallbackAt(savedDraft.callbackAt);
        setSelectedShiftId(savedDraft.selectedShiftId);
        setPledgeDollars(savedDraft.pledgeDollars);
        rotateIdempotencyKey();
      } else {
        resetFormForNewClaim();
      }
    } catch {
      setBanner({
        kind: "error",
        text: "Network error while claiming next call.",
      });
    } finally {
      setLoadingClaim(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canWrite, orgSlug, session.id, sessionStatus]);

  useEffect(() => {
    if (canWrite && sessionStatus === "active" && !didAutoClaimRef.current) {
      didAutoClaimRef.current = true;
      void claimNext();
    }
  }, [canWrite, sessionStatus, claimNext]);

  // Mid-call sessionStorage draft persistence
  const activeItemId = claimed?.item?.id ?? null;
  useEffect(() => {
    if (!activeItemId) return;
    writeCallDraft(session.id, activeItemId, {
      disposition,
      notes,
      callbackAt,
      selectedShiftId,
      pledgeDollars,
    });
  }, [
    session.id,
    activeItemId,
    disposition,
    notes,
    callbackAt,
    selectedShiftId,
    pledgeDollars,
  ]);

  // 5-minute lease heartbeat
  useEffect(() => {
    if (!activeItemId || !canWrite || sessionStatus !== "active") {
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
          clearCallDraft(session.id, activeItemId);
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
        // Silent transient network failure.
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activeItemId, canWrite, orgSlug, session.id, sessionStatus]);

  async function handleSkip() {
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
          text: data.error ?? "Failed to put supporter back in queue.",
        });
        return;
      }
      clearCallDraft(session.id, activeItemId);
      setClaimed(null);
      setBanner({
        kind: "success",
        text: "Skipped — supporter returned to the queue.",
      });
      await refreshSummary();
    } catch {
      setBanner({ kind: "error", text: "Network error skipping call." });
    } finally {
      setReleasing(false);
    }
  }

  async function handleResumeSession() {
    if (!canWrite) return;
    setResuming(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${session.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "active" }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setBanner({
          kind: "error",
          text: data.error ?? "Could not resume calling session.",
        });
        return;
      }
      setRecap(null);
      setSessionStatus("active");
      setConfirmEndSession(false);
      await refreshSummary();
      await claimNext();
    } catch {
      setBanner({ kind: "error", text: "Network error resuming session." });
    } finally {
      setResuming(false);
    }
  }

  async function handleEndSession(targetStatus: "completed" | "paused") {
    if (!canWrite) return;
    setEndingStatus(targetStatus);
    setConfirmEndSession(false);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${session.id}/end`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: targetStatus }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        recap?: SessionRecapShape;
      };
      if (!res.ok || !data.recap) {
        setBanner({
          kind: "error",
          text: data.error ?? "Could not update calling session status.",
        });
        return;
      }
      if (activeItemId) {
        clearCallDraft(session.id, activeItemId);
      }
      setClaimed(null);
      setShowMobileQr(false);
      setSessionStatus(targetStatus);
      setRecap(data.recap);
      if (targetStatus === "completed") {
        setCelebrateBurst(true);
      }
      await refreshSummary();
    } catch {
      setBanner({ kind: "error", text: "Network error ending session." });
    } finally {
      setEndingStatus(null);
    }
  }

  async function handleCopyText(
    text: string,
    setter: (v: boolean) => void,
    errMsg: string,
  ) {
    try {
      await navigator.clipboard.writeText(text);
      setter(true);
      window.setTimeout(() => setter(false), 2000);
    } catch {
      setBanner({ kind: "error", text: errMsg });
    }
  }

  async function handleSaveResult(overrideDisposition?: CallDisposition) {
    const finalDisposition = overrideDisposition ?? disposition;
    if (!activeItemId || !finalDisposition || !canWrite) return;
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
    if (finalDisposition === "callback") {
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
            disposition: finalDisposition,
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
          setSelectedShiftId("");
          rotateIdempotencyKey();
          setBanner({
            kind: "warning",
            text: "That shift just filled up. Your call lease is preserved — pick another shift or save without an RSVP.",
          });
          return;
        }
        if (data.code === "lease_lost") {
          clearCallDraft(session.id, activeItemId);
          setClaimed(null);
          setBanner({
            kind: "lease_lost",
            text: "Your call lease expired or was reassigned before saving.",
          });
          return;
        }
        if (data.code === "dnc_suppressed") {
          clearCallDraft(session.id, activeItemId);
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

      const savedName = claimed?.person?.first_name ?? "neighbor";
      clearCallDraft(session.id, activeItemId);
      setSaveToast(
        selectedShiftId
          ? `Saved for ${savedName} — shift booked & calendar invite queued.`
          : `Saved call result for ${savedName}.`,
      );
      window.setTimeout(() => setSaveToast(null), 3500);
      await refreshSummary();
      await claimNext();
    } catch {
      setBanner({
        kind: "error",
        text: "Network error — click Save again to retry safely without duplicating.",
      });
    } finally {
      setSaving(false);
    }
  }

  const nextShiftLabel = useMemo(() => {
    const first = claimed?.available_shifts[0];
    if (!first) return null;
    return formatShiftTimeRange(first.starts_at, first.ends_at, orgTimezone);
  }, [claimed?.available_shifts, orgTimezone]);

  const renderedScript = useMemo(() => {
    const raw = claimed?.script?.current_version?.body ?? "";
    if (!raw) return "";
    return renderScriptTemplate(raw, {
      first_name: claimed?.person?.first_name,
      last_name: claimed?.person?.last_name,
      org_name: orgName,
      caller_name: callerName,
      event_title: claimed?.target_event?.title,
      next_shift_date: nextShiftLabel,
      donate_url: claimed?.external_donate_url,
    });
  }, [claimed, orgName, callerName, nextShiftLabel]);

  const unresolvedScriptTokens = useMemo(
    () => detectUnresolvedPlaceholders(renderedScript),
    [renderedScript],
  );

  // Tightening #2: Hide/disable Text Follow-Up when no phone or do_not_contact is true.
  const canSendTextFollowUp = Boolean(
    claimed?.person?.phone && !claimed.person.do_not_contact,
  );
  const followUpText = useMemo(() => {
    if (!claimed?.person) return "";
    return buildFollowUpTextTemplate({
      mode: session.session_type,
      firstName: claimed.person.first_name,
      orgName,
      eventTitle: claimed.target_event?.title,
      nextShiftDate: nextShiftLabel,
      donateUrl: claimed.external_donate_url,
      disposition,
    });
  }, [claimed, session.session_type, orgName, nextShiftLabel, disposition]);
  const smsHref = useMemo(
    () =>
      canSendTextFollowUp
        ? buildSmsHref(claimed?.person?.phone, followUpText)
        : null,
    [canSendTextFollowUp, claimed?.person?.phone, followUpText],
  );

  const showTextFollowUpCard =
    canSendTextFollowUp &&
    (disposition === null ||
      disposition === "left_voicemail" ||
      disposition === "no_answer" ||
      disposition === "answered_positive");

  const doneCount = summary.queue.completed + summary.queue.skipped;
  const totalCount = summary.queue.total;
  const showActiveQueueControls =
    sessionStatus === "active" && recap === null;
  const showAttemptBadge =
    claimed?.item != null && claimed.item.attempt_count > 0;
  const willRetryOnMiss =
    claimed?.item != null &&
    claimed.item.attempt_count + 1 < session.max_attempts;

  return (
    <div className="space-y-5 pb-24 lg:pb-8">
      {saveToast ? (
        <div
          role="status"
          className="fixed right-4 bottom-4 z-50 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-950 shadow-lg"
        >
          {saveToast}
        </div>
      ) : null}

      {/* Header & Queue Progress Pearls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            href={`/app/${orgSlug}/calling`}
            className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          >
            ← Back to Calling Hub
          </Link>
          <h1 className="font-display mt-1 text-2xl font-extrabold tracking-tight text-[var(--brand-primary-hover)]">
            {session.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-[var(--brand-muted)]">
            {showActiveQueueControls ? (
              <>
                <span>
                  <strong className="text-[var(--brand-ink)]">
                    {summary.queue.pending}
                  </strong>{" "}
                  {pluralize(summary.queue.pending, "neighbor")} ready
                </span>
                {totalCount > 0 ? (
                  <ProgressPearls
                    total={Math.min(totalCount, 10)}
                    completed={Math.round(
                      (doneCount / Math.max(1, totalCount)) *
                        Math.min(totalCount, 10),
                    )}
                    label={`${doneCount} / ${totalCount} done`}
                  />
                ) : null}
              </>
            ) : (
              <span className="font-semibold text-[var(--brand-ink)]">
                Status: {formatSessionStatusLabel(sessionStatus)}
              </span>
            )}
            {session.session_type === "volunteer_recruitment" &&
            summary.rsvps_booked !== null ? (
              <span>
                Shifts booked: <strong>{summary.rsvps_booked}</strong>
              </span>
            ) : null}
            {session.session_type === "call_time" &&
            canAccessFinancials &&
            summary.total_pledged_cents !== null ? (
              <span>
                Pledged:{" "}
                <strong>{formatCurrency(summary.total_pledged_cents)}</strong>
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showActiveQueueControls ? (
            <button
              type="button"
              onClick={() => {
                if (!showMobileQr && typeof window !== "undefined") {
                  setCompanionUrl(
                    `${window.location.origin}/app/${orgSlug}/calling/${session.id}?mobile=1`,
                  );
                }
                setShowMobileQr((prev) => !prev);
              }}
              className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              {showMobileQr ? "Hide Mobile QR" : "Mobile Companion QR"}
            </button>
          ) : null}
          {canWrite && showActiveQueueControls ? (
            confirmEndSession ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5">
                <span className="text-xs font-semibold text-red-950">
                  End session for everyone?
                </span>
                <button
                  type="button"
                  disabled={endingStatus !== null}
                  onClick={() => void handleEndSession("completed")}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {endingStatus === "completed" ? (
                    <span
                      className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white"
                      aria-hidden="true"
                    />
                  ) : null}
                  {endingStatus === "completed" ? "Ending…" : "Yes, end session"}
                </button>
                <button
                  type="button"
                  disabled={endingStatus !== null}
                  onClick={() => setConfirmEndSession(false)}
                  className="inline-flex min-h-[30px] items-center rounded-md border border-red-200 bg-white px-2.5 text-xs font-semibold text-red-900 hover:bg-red-100"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  disabled={endingStatus !== null}
                  onClick={() => void handleEndSession("paused")}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60"
                >
                  {endingStatus === "paused" ? (
                    <span
                      className="h-3 w-3 animate-spin rounded-full border-2 border-amber-900/30 border-t-amber-900"
                      aria-hidden="true"
                    />
                  ) : null}
                  {endingStatus === "paused" ? "Pausing…" : "Pause"}
                </button>
                <button
                  type="button"
                  disabled={endingStatus !== null}
                  onClick={() => setConfirmEndSession(true)}
                  className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
                >
                  End Session
                </button>
              </>
            )
          ) : null}
        </div>
      </div>

      {/* Authenticated Mobile Companion QR (Zero bearer token in QR!) */}
      {showActiveQueueControls && showMobileQr ? (
        <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
          <QrCodeSvg
            value={companionUrl}
            size={132}
            label="Scan to open this calling session on your phone"
          />
          <div className="max-w-sm space-y-1 text-xs text-[var(--brand-muted)]">
            <p className="font-bold text-[var(--brand-ink)]">
              Open on your phone
            </p>
            <p>
              Scan this code to continue this session on mobile with tap-to-dial
              and Messages follow-ups. Requires your normal signed-in session —
              no secret token is stored in the QR code.
            </p>
          </div>
        </div>
      ) : null}

      {/* Session-End Recap Card */}
      {recap ? (
        <section className="relative overflow-hidden rounded-2xl border-2 border-[var(--brand-primary)] bg-white p-6 shadow-sm">
          <BobaCelebrationBurst
            active={celebrateBurst}
            label="Session complete"
          />
          <div className="relative z-10">
            <div>
              <p className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
                {recap.status === "completed"
                  ? "Session complete"
                  : "Session paused"}
              </p>
              <h2 className="font-display text-2xl font-extrabold text-[var(--brand-primary-hover)]">
                Nice work on the phones!
              </h2>
            </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
              <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                Total Calls
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
                {recap.total_calls ?? summary.total_attempts}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
              <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                Answered
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--brand-accent)]">
                {recap.answered_count ?? 0}
              </p>
            </div>
            {session.session_type === "volunteer_recruitment" ? (
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                  Shifts Booked
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--brand-primary)]">
                  {recap.rsvps_booked ?? summary.rsvps_booked ?? 0}
                </p>
              </div>
            ) : canAccessFinancials && recap.pledges_cents !== null && recap.pledges_cents !== undefined ? (
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                  Pledged
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--brand-primary)]">
                  {formatCurrency(recap.pledges_cents)}
                </p>
              </div>
            ) : null}
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
              <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                Returned to Queue
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
                {recap.released_count ?? 0}
              </p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            {canWrite && recap.status === "paused" ? (
              <button
                type="button"
                disabled={resuming}
                onClick={() => void handleResumeSession()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:cursor-not-allowed disabled:bg-neutral-300 disabled:text-neutral-600"
              >
                {resuming ? (
                  <span
                    className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
                    aria-hidden="true"
                  />
                ) : null}
                {resuming ? "Resuming…" : "Resume calling"}
              </button>
            ) : null}
            <Link
              href={`/app/${orgSlug}/calling`}
              className={`inline-flex min-h-[40px] items-center rounded-lg px-4 text-sm font-semibold ${
                canWrite && recap.status === "paused"
                  ? "taro-btn-secondary"
                  : "bg-[var(--brand-primary)] text-white hover:bg-[var(--brand-primary-hover)]"
              }`}
            >
              Back to Calling Hub
            </Link>
            <Link
              href={`/app/${orgSlug}/people`}
              className="taro-btn-secondary inline-flex min-h-[40px] items-center rounded-lg px-4 text-sm font-semibold"
            >
              Open People
            </Link>
          </div>
          </div>
        </section>
      ) : null}

      {isSuspended ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          This workspace is suspended. Live calling is disabled.
        </div>
      ) : isReadOnlyPlatformAdmin ? (
        <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]">
          Viewing in read-only Platform Admin mode — live call claiming is disabled.
        </div>
      ) : !recap && sessionStatus !== "active" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <span>
            This session is currently{" "}
            <strong>{formatSessionStatusLabel(sessionStatus)}</strong>.
            {sessionStatus === "paused"
              ? " Resume it when you're ready to keep calling."
              : " Reopen it from the Calling Hub to make more calls."}
          </span>
          {canWrite && sessionStatus === "paused" ? (
            <button
              type="button"
              disabled={resuming}
              onClick={() => void handleResumeSession()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
            >
              {resuming ? (
                <span
                  className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white"
                  aria-hidden="true"
                />
              ) : null}
              {resuming ? "Resuming…" : "Resume calling"}
            </button>
          ) : null}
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
          sessionStatus === "active" ? (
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

      {recap ? null : loadingClaim ? (
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center text-sm text-[var(--brand-muted)] shadow-sm">
          Loading next neighbor…
        </div>
      ) : exhausted ? (
        <TaroEmptyState
          title="Queue's all caught up!"
          description="No callable neighbors are waiting in this session right now. Add more people from People or return to the Calling Hub."
          action={
            <Link
              href={`/app/${orgSlug}/people`}
              className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
            >
              Add people
            </Link>
          }
          secondaryAction={
            <button
              type="button"
              onClick={() => void claimNext()}
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Check again
            </button>
          }
        />
      ) : claimed?.person && claimed.item ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* Left column: Sticky scrollable script panel so scrolling never leaves a void (D6) */}
          <div className="space-y-4 lg:sticky lg:top-6 lg:col-span-5 lg:max-h-[calc(100vh-4rem)] lg:self-start lg:overflow-y-auto">
            {claimed.script?.current_version ? (
              <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                    Script: {claimed.script.title}
                  </h2>
                  <span className="font-mono text-xs font-bold text-[var(--brand-primary)]">
                    v{claimed.script.current_version_number}
                  </span>
                </div>
                {unresolvedScriptTokens.length > 0 ? (
                  <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-950">
                    Unresolved placeholder:{" "}
                    <span className="font-mono font-semibold">
                      {unresolvedScriptTokens.join(", ")}
                    </span>
                  </p>
                ) : null}
                <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed text-[var(--brand-ink)]">
                  {renderedScript}
                </p>
              </section>
            ) : (
              <section className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-5 text-xs text-[var(--brand-muted)]">
                No script attached to this session. You can attach or create a
                starter script from the Calling Hub.
              </section>
            )}
          </div>

          {/* Right column: Supporter, Dialer, 2-step Text, Quick Actions, History, Sticky Disposition */}
          <div className="space-y-4 lg:col-span-7">
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-2xl font-bold text-[var(--brand-ink)]">
                      {claimed.person.first_name} {claimed.person.last_name}
                    </h2>
                    <Link
                      href={`/app/${orgSlug}/people/${claimed.person.id}`}
                      target="_blank"
                      className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                    >
                      Open profile ↗
                    </Link>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--brand-muted)]">
                    {claimed.person.phone ?? "No phone on file"} ·{" "}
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
                    {showAttemptBadge ? (
                      <span className="rounded-full border border-[var(--brand-border)] px-2.5 py-0.5 font-mono text-[var(--brand-muted)]">
                        {willRetryOnMiss
                          ? `will retry — attempt ${claimed.item.attempt_count + 1} of ${session.max_attempts}`
                          : `final attempt ${claimed.item.attempt_count + 1} of ${session.max_attempts}`}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Dialer Toggle + Call/Copy + Skip */}
                <div className="flex flex-col items-end gap-2">
                  <div className="inline-flex rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setDialerMode("tel")}
                      className={`rounded-md px-2.5 py-1 ${
                        dialerMode === "tel"
                          ? "bg-white text-[var(--brand-ink)] shadow-sm"
                          : "text-[var(--brand-muted)]"
                      }`}
                    >
                      Call from device
                    </button>
                    <button
                      type="button"
                      onClick={() => setDialerMode("gvoice")}
                      className={`rounded-md px-2.5 py-1 ${
                        dialerMode === "gvoice"
                          ? "bg-white text-[var(--brand-ink)] shadow-sm"
                          : "text-[var(--brand-muted)]"
                      }`}
                    >
                      Google Voice
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {claimed.person.phone ? (
                      dialerMode === "tel" && claimed.person.tel_href ? (
                        <a
                          href={claimed.person.tel_href}
                          className="inline-flex min-h-[42px] items-center rounded-lg bg-[var(--brand-accent)] px-4 text-sm font-bold text-white shadow-sm hover:opacity-95"
                        >
                          Call {claimed.person.phone}
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              claimed.person!.phone!,
                              setCopiedPhone,
                              "Could not copy phone number.",
                            )
                          }
                          className="inline-flex min-h-[42px] items-center rounded-lg bg-[var(--brand-accent)] px-4 text-sm font-bold text-white shadow-sm hover:opacity-95"
                        >
                          {copiedPhone
                            ? "Number copied ✓"
                            : `Copy ${claimed.person.phone}`}
                        </button>
                      )
                    ) : (
                      <span className="inline-flex min-h-[42px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-medium text-[var(--brand-muted)]">
                        No phone on file
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={releasing || saving}
                      onClick={() => void handleSkip()}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                    >
                      {releasing ? (
                        <span
                          className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--brand-primary)]/30 border-t-[var(--brand-primary)]"
                          aria-hidden="true"
                        />
                      ) : null}
                      {releasing ? "Skipping…" : "Skip / put back in queue"}
                    </button>
                  </div>
                </div>
              </div>

              {claimed.person.notes ? (
                <div className="mt-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-xs text-[var(--brand-ink)]">
                  <p className="font-bold text-[var(--brand-muted)] uppercase">
                    Notes
                  </p>
                  <p className="mt-1 whitespace-pre-wrap">
                    {claimed.person.notes}
                  </p>
                </div>
              ) : null}
            </section>

            {/* 2-Step Text Follow-Up (CallPage pattern; hidden if no phone or do_not_contact) */}
            {showTextFollowUpCard && smsHref ? (
              <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[var(--brand-ink)]">
                    Text Follow-Up
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowTextQr((prev) => !prev)}
                    className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                  >
                    {showTextQr ? "Hide SMS QR" : "Show SMS QR"}
                  </button>
                </div>
                <p className="mt-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-xs leading-relaxed text-[var(--brand-ink)]">
                  {followUpText}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href={smsHref}
                    className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-accent)] px-3.5 text-xs font-semibold text-white hover:opacity-95"
                  >
                    1. Open Messages to Send Text
                  </a>
                  <button
                    type="button"
                    disabled={saving || !disposition}
                    onClick={() => {
                      if (!disposition) return;
                      void handleSaveResult(disposition);
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    {saving ? (
                      <span
                        className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white"
                        aria-hidden="true"
                      />
                    ) : null}
                    2. Mark Text Sent &amp; Next Neighbor
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        followUpText,
                        setCopiedText,
                        "Could not copy follow-up text.",
                      )
                    }
                    className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  >
                    {copiedText ? "Copied ✓" : "Copy text"}
                  </button>
                </div>
                {!disposition ? (
                  <p className="mt-2 text-[11px] text-[var(--brand-muted)]">
                    Choose a call result below first to enable Mark Text Sent &amp; Next Neighbor.
                  </p>
                ) : null}
                {showTextQr ? (
                  <div className="mt-3 inline-flex flex-col items-center gap-1 rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <QrCodeSvg
                      value={smsHref}
                      size={132}
                      label="Scan to open pre-filled text message"
                    />
                    <span className="text-[11px] text-[var(--brand-muted)]">
                      Scan from your phone camera
                    </span>
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Always-Visible Quick Actions & Dispositions */}
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
              <h3 className="text-base font-bold text-[var(--brand-ink)]">
                Log Call Result
              </h3>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                      className={`min-h-[42px] rounded-lg border px-3 text-left text-sm font-semibold transition-colors ${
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
                    Follow-Up / Callback Date &amp; Time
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
              claimed.available_shifts.length > 0 &&
              (disposition === "answered_positive" || selectedShiftId !== "") ? (
                <div className="mt-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
                  <p className="text-xs font-bold text-emerald-950">
                    Book a Shift — {claimed.target_event?.title}
                  </p>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-xs">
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
                        className={`flex cursor-pointer items-start gap-2 rounded-lg border bg-white px-2.5 py-2 text-xs ${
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
                  {selectedShiftId ? (
                    <p className="text-xs font-semibold text-emerald-900">
                      We&apos;ll email a calendar invite automatically when you save.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {session.session_type === "call_time" && canAccessFinancials ? (
                <div className="mt-4 space-y-2.5">
                  <p className="text-xs font-semibold text-[var(--brand-ink)]">
                    Pledge Amount (USD, optional)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {PLEDGE_PRESETS.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setPledgeDollars(amt);
                          rotateIdempotencyKey();
                        }}
                        className={`min-h-[34px] rounded-lg border px-3 text-xs font-semibold ${
                          pledgeDollars === amt
                            ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                            : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                        }`}
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="Custom amount"
                    value={pledgeDollars}
                    onChange={(e) => {
                      setPledgeDollars(e.target.value);
                      rotateIdempotencyKey();
                    }}
                    className="min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                  />
                  {claimed.external_donate_url ? (
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(
                          claimed.external_donate_url!,
                          setCopiedDonate,
                          "Could not copy donate link.",
                        )
                      }
                      className="min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
                    >
                      {copiedDonate ? "Donate Link Copied!" : "Copy Donate Link"}
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-4">
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Call Notes (auto-saved draft)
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

              {/* Sticky disposition bar on mobile */}
              <div className="sticky bottom-0 mt-4 -mx-5 border-t border-[var(--brand-border)] bg-white/95 px-5 py-3 backdrop-blur lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0">
                <button
                  type="button"
                  disabled={!disposition || saving}
                  onClick={() => void handleSaveResult()}
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-bold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                >
                  {saving ? (
                    <span
                      className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                      aria-hidden="true"
                    />
                  ) : null}
                  {saving ? "Saving…" : "Save Result & Next Call"}
                </button>
              </div>
            </section>

            {/* Complete Scrollable History */}
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold tracking-wide text-[var(--brand-muted)] uppercase">
                  History
                </h3>
                <Link
                  href={`/app/${orgSlug}/people/${claimed.person.id}`}
                  target="_blank"
                  className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  Full profile ↗
                </Link>
              </div>
              {claimed.recent_calls.length === 0 &&
              claimed.recent_activities.length === 0 ? (
                <p className="mt-2 text-xs text-[var(--brand-muted)]">
                  No prior calls or logged activities yet.
                </p>
              ) : (
                <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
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
                      {canAccessFinancials && c.pledge_amount_cents ? (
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
                      {canAccessFinancials && a.amount_cents ? (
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
        </div>
      ) : canWrite && sessionStatus === "active" ? (
        <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-10 text-center shadow-sm">
          <button
            type="button"
            onClick={() => {
              setBanner(null);
              void claimNext();
            }}
            className="min-h-[44px] rounded-lg bg-[var(--brand-primary)] px-5 text-sm font-bold text-white hover:bg-[var(--brand-primary-hover)]"
          >
            Claim Next Call
          </button>
        </div>
      ) : null}
    </div>
  );
}
