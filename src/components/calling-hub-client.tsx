"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { TaroEmptyState } from "@/components/taro-pizzazz";
import {
  detectUnresolvedPlaceholders,
  preventEnterSubmitOnSelect,
  SCRIPT_MERGE_VARIABLES,
  STARTER_SCRIPTS,
} from "@/lib/calling/script-utils";
import { pluralize } from "@/lib/ui/format";
import type {
  CallMode,
  CallScriptStatus,
  CallSessionStatus,
} from "@/lib/validation/calling";

export interface HubQueueCounts {
  pending: number;
  leased: number;
  completed: number;
  skipped: number;
  dnc_suppressed: number;
  total: number;
}

export interface HubScriptItem {
  id: string;
  script_type: CallMode;
  title: string;
  status: CallScriptStatus;
  current_version_number: number;
  current_body: string;
  updated_at: string;
}

export interface HubSessionItem {
  id: string;
  session_type: CallMode;
  title: string;
  script_id: string | null;
  source_segment_id: string | null;
  target_event_id: string | null;
  status: CallSessionStatus;
  max_attempts: number;
  created_by: string | null;
  created_at: string;
  closed_at: string | null;
  queue: HubQueueCounts;
}

export interface HubSegmentOption {
  id: string;
  name: string;
  requires_financial_access: boolean;
  total_people: number;
  callable_with_phone: number;
}

function formatSegmentOptionLabel(seg: HubSegmentOption): string {
  const fin = seg.requires_financial_access ? " · Financial" : "";
  return `${seg.name} (${seg.total_people} people · ${seg.callable_with_phone} with phone${fin})`;
}

export interface HubEventOption {
  id: string;
  title: string;
}

interface ScriptVersionEntry {
  id: string;
  version_number: number;
  body: string;
  created_at: string;
}

interface PopulateBreakdown {
  added: number;
  skipped_already_queued: number;
  skipped_dnc: number;
  skipped_bad_phone: number;
  skipped_no_phone: number;
  remaining_eligible: number;
}

interface CallingHubClientProps {
  orgSlug: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  isAdmin: boolean;
  currentUserId: string;
  canWrite: boolean;
  canArchiveScript: boolean;
  canAccessFinancials: boolean;
  canSeeCallTimeTab: boolean;
  needsFinancialMfaStepUp: boolean;
  mfaStepUpHref: string;
  initialScripts: HubScriptItem[];
  initialSessions: HubSessionItem[];
  segments: HubSegmentOption[];
  events: HubEventOption[];
}

const SESSION_STATUS_BADGES: Record<CallSessionStatus, string> = {
  draft: "border-neutral-300 bg-neutral-100 text-neutral-800",
  active: "border-emerald-300 bg-emerald-50 text-emerald-900",
  paused: "border-amber-300 bg-amber-50 text-amber-950",
  completed: "border-neutral-300 bg-neutral-100 text-neutral-700",
};

export function CallingHubClient({
  orgSlug,
  isSuspended,
  isReadOnlyPlatformAdmin,
  isAdmin,
  currentUserId,
  canWrite,
  canArchiveScript,
  canAccessFinancials,
  canSeeCallTimeTab,
  needsFinancialMfaStepUp,
  mfaStepUpHref,
  initialScripts,
  initialSessions,
  segments,
  events,
}: CallingHubClientProps) {
  const [activeMode, setActiveMode] = useState<CallMode>("volunteer_recruitment");
  const [scripts, setScripts] = useState<HubScriptItem[]>(initialScripts);
  const [sessions, setSessions] = useState<HubSessionItem[]>(initialSessions);
  const [showArchivedScripts, setShowArchivedScripts] = useState(false);
  const [showCreateSessionForm, setShowCreateSessionForm] = useState(false);
  const [showCreateScriptForm, setShowCreateScriptForm] = useState(false);
  const [sessionSearch, setSessionSearch] = useState("");
  const [scriptSearch, setScriptSearch] = useState("");
  const [visibleSessionsCount, setVisibleSessionsCount] = useState(15);
  const [visibleScriptsCount, setVisibleScriptsCount] = useState(15);

  const [banner, setBanner] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);

  // Create script form
  const [newScriptTitle, setNewScriptTitle] = useState("");
  const [newScriptBody, setNewScriptBody] = useState("");
  const [creatingScript, setCreatingScript] = useState(false);

  // Edit script state
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [editScriptTitle, setEditScriptTitle] = useState("");
  const [editScriptBody, setEditScriptBody] = useState("");
  const [savingScriptId, setSavingScriptId] = useState<string | null>(null);

  // Version history state
  const [expandedVersionsId, setExpandedVersionsId] = useState<string | null>(null);
  const [versionsCache, setVersionsCache] = useState<
    Record<string, ScriptVersionEntry[]>
  >({});
  const [loadingVersionsId, setLoadingVersionsId] = useState<string | null>(null);

  // Create session form
  const [newSessionTitle, setNewSessionTitle] = useState("");
  const [newSessionScriptId, setNewSessionScriptId] = useState("");
  const [newSessionSegmentId, setNewSessionSegmentId] = useState("");
  const [newSessionEventId, setNewSessionEventId] = useState("");
  const [newSessionMaxAttempts, setNewSessionMaxAttempts] = useState(3);
  const [creatingSession, setCreatingSession] = useState(false);
  const createSessionRequestIdRef = useRef<string | null>(null);

  // Session actions & populate state
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [populateOpenId, setPopulateOpenId] = useState<string | null>(null);
  const [populateSegmentBySession, setPopulateSegmentBySession] = useState<
    Record<string, string>
  >({});
  const [populateBreakdownBySession, setPopulateBreakdownBySession] = useState<
    Record<string, PopulateBreakdown>
  >({});

  const scriptQuery = scriptSearch.trim().toLowerCase();
  const visibleScripts = scripts.filter(
    (s) =>
      s.script_type === activeMode &&
      (showArchivedScripts || s.status === "active") &&
      (!scriptQuery ||
        s.title.toLowerCase().includes(scriptQuery) ||
        s.current_body.toLowerCase().includes(scriptQuery)),
  );
  const displayedScripts = visibleScripts.slice(0, visibleScriptsCount);
  const activeScriptsForMode = scripts.filter(
    (s) => s.script_type === activeMode && s.status === "active",
  );
  const sessionQuery = sessionSearch.trim().toLowerCase();
  const visibleSessions = sessions.filter(
    (s) =>
      s.session_type === activeMode &&
      (!sessionQuery || s.title.toLowerCase().includes(sessionQuery)),
  );
  const displayedSessions = visibleSessions.slice(0, visibleSessionsCount);

  // Spec v1.1 §4: NEVER allow financial segments in volunteer_recruitment sessions (even for admin)
  const modeSafeSegments =
    activeMode === "volunteer_recruitment"
      ? segments.filter((seg) => !seg.requires_financial_access)
      : segments;
  const selectedNewSegment =
    modeSafeSegments.find((seg) => seg.id === newSessionSegmentId) ?? null;

  const isCallTimeLocked =
    activeMode === "call_time" && !canAccessFinancials;

  function defaultTitleForMode(mode: CallMode): string {
    const label =
      mode === "volunteer_recruitment" ? "Volunteer Calls" : "Call Time";
    const dateLabel = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    return `${label} — ${dateLabel}`;
  }

  function openCreateSessionForm() {
    if (!newSessionTitle.trim()) {
      setNewSessionTitle(defaultTitleForMode(activeMode));
    }
    if (!newSessionScriptId && activeScriptsForMode.length > 0) {
      setNewSessionScriptId(activeScriptsForMode[0]!.id);
    }
    createSessionRequestIdRef.current =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setShowCreateSessionForm(true);
  }

  function switchMode(mode: CallMode) {
    setActiveMode(mode);
    setBanner(null);
    setNewSessionTitle("");
    setNewSessionScriptId("");
    setNewSessionSegmentId("");
    setNewSessionEventId("");
    setEditingScriptId(null);
    setPopulateOpenId(null);
  }

  async function handleCreateScript(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || isCallTimeLocked) return;
    setCreatingScript(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/calling/scripts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script_type: activeMode,
          title: newScriptTitle.trim(),
          body: newScriptBody,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        script?: {
          id: string;
          script_type: CallMode;
          title: string;
          status: CallScriptStatus;
          current_version_number: number;
          updated_at: string;
        };
        current_version?: { body: string };
      };
      if (!res.ok || !data.script) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to create script.",
        });
        return;
      }
      setScripts((prev) => [
        {
          ...data.script!,
          current_body: data.current_version?.body ?? newScriptBody,
        },
        ...prev,
      ]);
      setNewScriptTitle("");
      setNewScriptBody("");
      setShowCreateScriptForm(false);
      setBanner({ kind: "success", text: "Script created (v1)." });
    } catch {
      setBanner({ kind: "error", text: "Network error creating script." });
    } finally {
      setCreatingScript(false);
    }
  }

  async function handleSaveScriptEdit(scriptId: string) {
    if (!canWrite) return;
    setSavingScriptId(scriptId);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/scripts/${scriptId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: editScriptTitle.trim(),
            body: editScriptBody,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        script?: {
          id: string;
          title: string;
          status: CallScriptStatus;
          current_version_number: number;
          updated_at: string;
        };
        current_version?: { body: string };
      };
      if (!res.ok || !data.script) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to update script.",
        });
        return;
      }
      setScripts((prev) =>
        prev.map((s) =>
          s.id === scriptId
            ? {
                ...s,
                title: data.script!.title,
                status: data.script!.status,
                current_version_number: data.script!.current_version_number,
                current_body: data.current_version?.body ?? editScriptBody,
                updated_at: data.script!.updated_at,
              }
            : s,
        ),
      );
      setVersionsCache((prev) => {
        const next = { ...prev };
        delete next[scriptId];
        return next;
      });
      setEditingScriptId(null);
      setBanner({
        kind: "success",
        text: `Script saved (v${data.script.current_version_number}).`,
      });
    } catch {
      setBanner({ kind: "error", text: "Network error updating script." });
    } finally {
      setSavingScriptId(null);
    }
  }

  async function handleToggleArchiveScript(script: HubScriptItem) {
    if (!canArchiveScript) return;
    const nextStatus: CallScriptStatus =
      script.status === "active" ? "archived" : "active";
    setSavingScriptId(script.id);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/scripts/${script.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        script?: { status: CallScriptStatus; updated_at: string };
      };
      if (!res.ok || !data.script) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to update script status.",
        });
        return;
      }
      setScripts((prev) =>
        prev.map((s) =>
          s.id === script.id
            ? {
                ...s,
                status: data.script!.status,
                updated_at: data.script!.updated_at,
              }
            : s,
        ),
      );
      setBanner({
        kind: "success",
        text:
          nextStatus === "archived"
            ? "Script archived."
            : "Script restored to active.",
      });
    } catch {
      setBanner({ kind: "error", text: "Network error updating script." });
    } finally {
      setSavingScriptId(null);
    }
  }

  async function handleToggleVersions(scriptId: string) {
    if (expandedVersionsId === scriptId) {
      setExpandedVersionsId(null);
      return;
    }
    setExpandedVersionsId(scriptId);
    if (versionsCache[scriptId]) return;
    setLoadingVersionsId(scriptId);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/scripts/${scriptId}`,
      );
      const data = (await res.json()) as { versions?: ScriptVersionEntry[] };
      if (res.ok && data.versions) {
        setVersionsCache((prev) => ({ ...prev, [scriptId]: data.versions! }));
      }
    } finally {
      setLoadingVersionsId(null);
    }
  }

  async function handleCreateSession(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || isCallTimeLocked) return;
    setCreatingSession(true);
    setBanner(null);
    try {
      const reqId =
        createSessionRequestIdRef.current ??
        (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      createSessionRequestIdRef.current = reqId;

      const payload: Record<string, unknown> = {
        session_type: activeMode,
        title: newSessionTitle.trim(),
        max_attempts: Number(newSessionMaxAttempts) || 3,
        client_request_id: reqId,
        enqueue_on_create: Boolean(newSessionSegmentId),
        max_queue_size: 1000,
      };
      if (newSessionScriptId) payload.script_id = newSessionScriptId;
      if (newSessionSegmentId) payload.source_segment_id = newSessionSegmentId;
      if (activeMode === "volunteer_recruitment" && newSessionEventId) {
        payload.target_event_id = newSessionEventId;
      }

      const res = await fetch(`/api/orgs/${orgSlug}/calling/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        session?: Omit<HubSessionItem, "queue">;
        enqueued_count?: number;
        skip_reasons?: Record<string, number> | null;
      };
      if (!res.ok || !data.session) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to create call session.",
        });
        return;
      }
      const enqueued = data.enqueued_count ?? 0;
      setSessions((prev) => [
        {
          ...data.session!,
          queue: {
            pending: enqueued,
            leased: 0,
            completed: 0,
            skipped: 0,
            dnc_suppressed: 0,
            total: enqueued,
          },
        },
        ...prev,
      ]);
      createSessionRequestIdRef.current = null;
      setNewSessionTitle("");
      setNewSessionScriptId("");
      setNewSessionSegmentId("");
      setNewSessionEventId("");
      setNewSessionMaxAttempts(3);
      setShowCreateSessionForm(false);
      if (newSessionSegmentId && enqueued === 0) {
        const reasons = Object.entries(data.skip_reasons ?? {})
          .filter(([, count]) => typeof count === "number" && count > 0)
          .map(([k, count]) => `${k.replaceAll("_", " ")}: ${count}`)
          .join(" · ");
        setBanner({
          kind: "error",
          text: `Session created, but 0 callable neighbors matched.${reasons ? ` Skipped — ${reasons}.` : " Add phone numbers or choose another list."}`,
        });
      } else {
        setBanner({
          kind: "success",
          text:
            enqueued > 0
              ? `Session created — ${enqueued} ${pluralize(enqueued, "neighbor")} queued and ready to call!`
              : "Calling session created.",
        });
      }
    } catch {
      setBanner({ kind: "error", text: "Network error creating session." });
    } finally {
      setCreatingSession(false);
    }
  }

  async function handleUpdateSessionStatus(
    sessionId: string,
    status: CallSessionStatus,
  ) {
    if (!canWrite) return;
    setBusySessionId(sessionId);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${sessionId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        session?: Omit<HubSessionItem, "queue">;
      };
      if (!res.ok || !data.session) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to update session status.",
        });
        return;
      }
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status: data.session!.status,
                closed_at: data.session!.closed_at,
                queue:
                  status === "completed"
                    ? {
                        ...s.queue,
                        pending: s.queue.pending + s.queue.leased,
                        leased: 0,
                      }
                    : s.queue,
              }
            : s,
        ),
      );
    } catch {
      setBanner({ kind: "error", text: "Network error updating session." });
    } finally {
      setBusySessionId(null);
    }
  }

  async function handlePopulateSession(sessionId: string) {
    if (!canWrite) return;
    const segId = populateSegmentBySession[sessionId];
    if (!segId) {
      setBanner({ kind: "error", text: "Choose a saved segment to populate." });
      return;
    }
    setBusySessionId(sessionId);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/calling/sessions/${sessionId}/populate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ segment_id: segId }),
        },
      );
      const data = (await res.json()) as PopulateBreakdown & { error?: string };
      if (!res.ok) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to populate queue.",
        });
        return;
      }
      setPopulateBreakdownBySession((prev) => ({
        ...prev,
        [sessionId]: {
          added: data.added,
          skipped_already_queued: data.skipped_already_queued,
          skipped_dnc: data.skipped_dnc,
          skipped_bad_phone: data.skipped_bad_phone,
          skipped_no_phone: data.skipped_no_phone,
          remaining_eligible: data.remaining_eligible,
        },
      }));
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                queue: {
                  ...s.queue,
                  pending: s.queue.pending + data.added,
                  total: s.queue.total + data.added,
                },
              }
            : s,
        ),
      );
      setBanner({
        kind: "success",
        text: `Added ${data.added} ${pluralize(data.added, "neighbor")} to the call list.`,
      });
    } catch {
      setBanner({ kind: "error", text: "Network error adding people to the call list." });
    } finally {
      setBusySessionId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
            Relationship Calling
          </h1>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Manage call scripts, segment-backed queues, and live click-to-call sessions.
          </p>
        </div>
        <div
          className="inline-flex rounded-xl border border-[var(--brand-border)] bg-white p-1 shadow-sm"
          role="tablist"
          aria-label="Calling modes"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "volunteer_recruitment"}
            onClick={() => switchMode("volunteer_recruitment")}
            className={`min-h-[38px] rounded-lg px-3.5 text-sm font-semibold transition-colors ${
              activeMode === "volunteer_recruitment"
                ? "bg-[var(--brand-primary)] text-white"
                : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            }`}
          >
            Volunteer Recruitment
          </button>
          {canSeeCallTimeTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === "call_time"}
              onClick={() => switchMode("call_time")}
              className={`min-h-[38px] rounded-lg px-3.5 text-sm font-semibold transition-colors ${
                activeMode === "call_time"
                  ? "bg-[var(--brand-primary)] text-white"
                  : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              }`}
            >
              Candidate Call Time
            </button>
          ) : null}
        </div>
      </div>

      {isSuspended ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          This workspace is suspended. Calling scripts, sessions, and queues are read-only.
        </div>
      ) : isReadOnlyPlatformAdmin ? (
        <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]">
          Viewing in read-only Platform Admin mode.
        </div>
      ) : null}

      {banner ? (
        <div
          role={banner.kind === "error" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-3 text-sm ${
            banner.kind === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      {isCallTimeLocked && needsFinancialMfaStepUp ? (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-6 shadow-sm">
          <h2 className="text-base font-bold text-amber-950">
            Two-factor verification required for Candidate Call Time
          </h2>
          <p className="mt-1 text-sm text-amber-900">
            Your organizer account has Call Time / Donor access, which requires an authenticator app (2FA) before viewing donor scripts, queues, or pledges.
          </p>
          <Link
            href={mfaStepUpHref}
            className="mt-4 inline-flex min-h-[40px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
          >
            Verify with authenticator app →
          </Link>
        </section>
      ) : (
        <div className="space-y-8">
          {/* Call Sessions */}
          <section className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[var(--brand-ink)]">
                  {activeMode === "volunteer_recruitment"
                    ? "Volunteer Recruitment Sessions"
                    : "Candidate Call Time Sessions"}{" "}
                  ({visibleSessions.length})
                </h2>
                <p className="text-xs text-[var(--brand-muted)]">
                  {activeMode === "volunteer_recruitment"
                    ? "Reach neighbors about upcoming shifts and events. Donor lists are excluded from volunteer recruitment calls."
                    : "Candidate and principal fundraising calls. Pledges logged here are saved as planned staff-only activities."}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="calling-session-search" className="sr-only">
                  Search calling sessions
                </label>
                <input
                  id="calling-session-search"
                  type="search"
                  value={sessionSearch}
                  onChange={(e) => {
                    setSessionSearch(e.target.value);
                    setVisibleSessionsCount(15);
                  }}
                  placeholder="Search sessions..."
                  className="min-h-[44px] w-48 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
                />
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (showCreateSessionForm) {
                        setShowCreateSessionForm(false);
                      } else {
                        openCreateSessionForm();
                      }
                    }}
                    className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                  >
                    {showCreateSessionForm ? "Close Form" : "+ New Session"}
                  </button>
                ) : null}
              </div>
            </div>

            {canWrite && showCreateSessionForm ? (
              <form
                onSubmit={handleCreateSession}
                className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                <div className="sm:col-span-2">
                  <label
                    htmlFor="new-session-title"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Session Title *
                  </label>
                  <input
                    id="new-session-title"
                    required
                    value={newSessionTitle}
                    onChange={(e) => setNewSessionTitle(e.target.value)}
                    placeholder="Example: Saturday Canvass Calls"
                    maxLength={140}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-session-script"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Call Script
                  </label>
                  <select
                    id="new-session-script"
                    value={newSessionScriptId}
                    onKeyDown={preventEnterSubmitOnSelect}
                    onChange={(e) => setNewSessionScriptId(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="">No script attached</option>
                    {activeScriptsForMode.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} (v{s.current_version_number})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="new-session-segment"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Who should we call?
                  </label>
                  <select
                    id="new-session-segment"
                    value={newSessionSegmentId}
                    onKeyDown={preventEnterSubmitOnSelect}
                    onChange={(e) => setNewSessionSegmentId(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="">Choose later</option>
                    {modeSafeSegments.map((seg) => (
                      <option key={seg.id} value={seg.id}>
                        {formatSegmentOptionLabel(seg)}
                      </option>
                    ))}
                  </select>
                  {selectedNewSegment ? (
                    <p
                      className={`mt-1 text-[11px] font-medium ${
                        selectedNewSegment.callable_with_phone === 0
                          ? "text-amber-900"
                          : "text-[var(--brand-muted)]"
                      }`}
                    >
                      {selectedNewSegment.callable_with_phone === 0
                        ? "0 neighbors with a callable phone in this list — add phone numbers or pick another list."
                        : `Ready to dial: ${selectedNewSegment.callable_with_phone} ${pluralize(selectedNewSegment.callable_with_phone, "neighbor")} with a phone number.`}
                    </p>
                  ) : null}
                </div>
                <div>
                  <label
                    htmlFor="new-session-max-attempts"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Max Attempts
                  </label>
                  <input
                    id="new-session-max-attempts"
                    type="number"
                    min={1}
                    max={10}
                    value={newSessionMaxAttempts}
                    onChange={(e) =>
                      setNewSessionMaxAttempts(Number(e.target.value))
                    }
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-[var(--brand-muted)]">
                    Calls per neighbor before stopping (1–10).
                  </p>
                </div>
                {activeMode === "volunteer_recruitment" ? (
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="new-session-event"
                      className="block text-xs font-semibold text-[var(--brand-ink)]"
                    >
                      Target Event (optional, for one-click RSVP)
                    </label>
                    <select
                      id="new-session-event"
                      value={newSessionEventId}
                      onKeyDown={preventEnterSubmitOnSelect}
                      onChange={(e) => setNewSessionEventId(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                    >
                      <option value="">None</option>
                      {events.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="flex flex-col justify-end gap-1.5">
                  <button
                    type="submit"
                    disabled={creatingSession || !newSessionTitle.trim()}
                    className="min-h-[44px] w-full rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    {creatingSession ? "Creating..." : "Create Session"}
                  </button>
                  {!newSessionTitle.trim() ? (
                    <p className="text-[11px] text-[var(--brand-muted)]">
                      Enter a session title to create.
                    </p>
                  ) : null}
                </div>
              </form>
            ) : null}

            {displayedSessions.length === 0 ? (
              <TaroEmptyState
                compact
                title={
                  sessionQuery
                    ? "No matching calling sessions"
                    : "Ready to start calling"
                }
                description={
                  sessionQuery
                    ? "No calling sessions match your search."
                    : `Create a ${activeMode === "volunteer_recruitment" ? "volunteer recruitment" : "call time"} session to queue neighbors and start dialing in one screen.`
                }
                action={
                  canWrite && !sessionQuery ? (
                    <button
                      type="button"
                      onClick={openCreateSessionForm}
                      className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                    >
                      Create a calling session
                    </button>
                  ) : null
                }
              />
            ) : (
              <>
              <ul className="space-y-3">
                {displayedSessions.map((session) => {
                  const canCloseOrReopen =
                    canWrite &&
                    (isAdmin || session.created_by === currentUserId);
                  const breakdown = populateBreakdownBySession[session.id];
                  const isBusy = busySessionId === session.id;
                  return (
                    <li
                      key={session.id}
                      className="rounded-xl border border-[var(--brand-border)] bg-white p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-[var(--brand-ink)]">
                              {session.title}
                            </h3>
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold uppercase ${SESSION_STATUS_BADGES[session.status]}`}
                            >
                              {session.status}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-[var(--brand-muted)]">
                            Queue: <strong>{session.queue.pending}</strong> pending ·{" "}
                            <strong>{session.queue.leased}</strong> leased ·{" "}
                            <strong>{session.queue.completed}</strong> completed ·{" "}
                            <strong>{session.queue.skipped}</strong> skipped ·{" "}
                            <strong>{session.queue.dnc_suppressed}</strong> Do not contact ({session.queue.total} total) · Max {session.max_attempts} attempts
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {session.queue.pending + session.queue.leased === 0 &&
                          session.status !== "completed" ? (
                            <>
                              <button
                                type="button"
                                disabled
                                className="inline-flex min-h-[38px] cursor-not-allowed items-center rounded-xl bg-[var(--brand-primary)]/40 px-3.5 text-xs font-semibold text-white"
                                title="Add callable people to this call list first."
                              >
                                Open Live Caller →
                              </button>
                              {canWrite ? (
                                <button
                                  type="button"
                                  onClick={() => setPopulateOpenId(session.id)}
                                  className="min-h-[38px] rounded-xl border border-[var(--brand-primary)] bg-[var(--brand-surface)] px-3 text-xs font-semibold text-[var(--brand-primary-hover)] hover:bg-[var(--brand-border)]/40"
                                >
                                  Add people to this call list
                                </button>
                              ) : null}
                            </>
                          ) : (
                            <Link
                              href={`/app/${orgSlug}/calling/${session.id}`}
                              className="inline-flex min-h-[38px] items-center rounded-xl bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                            >
                              Open Live Caller →
                            </Link>
                          )}
                          {canWrite &&
                          session.status !== "completed" &&
                          session.queue.pending + session.queue.leased > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPopulateOpenId(
                                  populateOpenId === session.id
                                    ? null
                                    : session.id,
                                )
                              }
                              className="min-h-[38px] rounded-xl border border-[var(--brand-border)] px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                            >
                              Add people to the call list
                            </button>
                          ) : null}
                          {canWrite && session.status === "active" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdateSessionStatus(
                                  session.id,
                                  "paused",
                                )
                              }
                              className="min-h-[38px] rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950 disabled:opacity-50"
                            >
                              Pause
                            </button>
                          ) : null}
                          {canWrite &&
                          (session.status === "paused" ||
                            session.status === "draft") ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdateSessionStatus(
                                  session.id,
                                  "active",
                                )
                              }
                              className="min-h-[38px] rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-semibold text-emerald-900 disabled:opacity-50"
                            >
                              Resume
                            </button>
                          ) : null}
                          {canCloseOrReopen &&
                          session.status !== "completed" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdateSessionStatus(
                                  session.id,
                                  "completed",
                                )
                              }
                              className="min-h-[38px] rounded-xl border border-neutral-300 bg-neutral-50 px-3 text-xs font-semibold text-neutral-800 disabled:opacity-50"
                            >
                              Complete
                            </button>
                          ) : null}
                          {canCloseOrReopen &&
                          session.status === "completed" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdateSessionStatus(
                                  session.id,
                                  "active",
                                )
                              }
                              className="min-h-[38px] rounded-xl border border-[var(--brand-border)] px-3 text-xs font-semibold text-[var(--brand-ink)] disabled:opacity-50"
                            >
                              Reopen
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {populateOpenId === session.id ? (
                        <div className="mt-3 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={populateSegmentBySession[session.id] ?? ""}
                              onKeyDown={preventEnterSubmitOnSelect}
                              onChange={(e) =>
                                setPopulateSegmentBySession((prev) => ({
                                  ...prev,
                                  [session.id]: e.target.value,
                                }))
                              }
                              aria-label="Segment to populate queue"
                              className="min-h-[36px] min-w-[200px] flex-1 rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
                            >
                              <option value="">Who should we call?…</option>
                              {modeSafeSegments.map((seg) => (
                                <option key={seg.id} value={seg.id}>
                                  {formatSegmentOptionLabel(seg)}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={
                                isBusy || !populateSegmentBySession[session.id]
                              }
                              onClick={() =>
                                void handlePopulateSession(session.id)
                              }
                              className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              {isBusy ? "Adding..." : "Add to call list"}
                            </button>
                          </div>
                          {breakdown ? (
                            <p className="mt-2 text-xs text-[var(--brand-ink)]">
                              Added: <strong>{breakdown.added}</strong> · Already queued:{" "}
                              <strong>{breakdown.skipped_already_queued}</strong> · Do not contact skipped:{" "}
                              <strong>{breakdown.skipped_dnc}</strong> · Bad phone:{" "}
                              <strong>{breakdown.skipped_bad_phone}</strong> · No phone:{" "}
                              <strong>{breakdown.skipped_no_phone}</strong> · Remaining eligible:{" "}
                              <strong>{breakdown.remaining_eligible}</strong>
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {visibleSessions.length > visibleSessionsCount ? (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setVisibleSessionsCount((prev) => prev + 15)}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  >
                    Show more sessions ({visibleSessions.length - visibleSessionsCount} remaining)
                  </button>
                </div>
              ) : null}
              </>
            )}
          </section>

          {/* Archive-only Call Scripts */}
          <section className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[var(--brand-ink)]">
                  Call Scripts ({visibleScripts.length})
                </h2>
                <p className="text-xs text-[var(--brand-muted)]">
                  Saving edits creates a new version of this script so past call records stay accurate.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="calling-script-search" className="sr-only">
                  Search call scripts
                </label>
                <input
                  id="calling-script-search"
                  type="search"
                  value={scriptSearch}
                  onChange={(e) => {
                    setScriptSearch(e.target.value);
                    setVisibleScriptsCount(15);
                  }}
                  placeholder="Search scripts..."
                  className="min-h-[44px] w-48 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
                />
                <label className="inline-flex min-h-[44px] items-center gap-2 text-xs font-medium text-[var(--brand-muted)]">
                  <input
                    type="checkbox"
                    checked={showArchivedScripts}
                    onChange={(e) => setShowArchivedScripts(e.target.checked)}
                  />
                  Show archived
                </label>
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => setShowCreateScriptForm((prev) => !prev)}
                    className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                  >
                    {showCreateScriptForm ? "Close Form" : "+ New Script"}
                  </button>
                ) : null}
              </div>
            </div>

            {canWrite && showCreateScriptForm ? (
              <form
                onSubmit={handleCreateScript}
                className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
              >
                <div>
                  <label
                    htmlFor="new-script-title"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Script Title *
                  </label>
                  <input
                    id="new-script-title"
                    required
                    value={newScriptTitle}
                    onChange={(e) => setNewScriptTitle(e.target.value)}
                    placeholder="Example: Weekend Canvass Recruitment"
                    maxLength={120}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="new-script-body"
                      className="block text-xs font-semibold text-[var(--brand-ink)]"
                    >
                      Script Body *
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const starter = STARTER_SCRIPTS[activeMode];
                        if (!newScriptTitle.trim()) {
                          setNewScriptTitle(starter.title);
                        }
                        setNewScriptBody(starter.body);
                      }}
                      className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                    >
                      Use starter script
                    </button>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {SCRIPT_MERGE_VARIABLES.map((v) => (
                      <button
                        key={v.token}
                        type="button"
                        onClick={() =>
                          setNewScriptBody((prev) =>
                            prev ? `${prev} ${v.token}` : v.token,
                          )
                        }
                        className="rounded-md border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--brand-primary-hover)] hover:border-[var(--brand-primary)]"
                      >
                        + {v.label}
                      </button>
                    ))}
                  </div>
                  <textarea
                    id="new-script-body"
                    required
                    rows={4}
                    value={newScriptBody}
                    onChange={(e) => setNewScriptBody(e.target.value)}
                    placeholder="Opening, ask, and key talking points…"
                    maxLength={8000}
                    className="mt-1.5 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm"
                  />
                  {(() => {
                    const unknownTokens = detectUnresolvedPlaceholders(newScriptBody).filter(
                      (tok) => !SCRIPT_MERGE_VARIABLES.some((v) => v.token === tok),
                    );
                    if (unknownTokens.length === 0) return null;
                    return (
                      <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
                        Check placeholder{unknownTokens.length === 1 ? "" : "s"} before calling:{" "}
                        <span className="font-mono font-semibold">
                          {unknownTokens.join(", ")}
                        </span>
                      </p>
                    );
                  })()}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={
                      creatingScript ||
                      !newScriptTitle.trim() ||
                      !newScriptBody.trim()
                    }
                    className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    {creatingScript ? "Saving..." : "Create Script"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateScriptForm(false)}
                    className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)]"
                  >
                    Cancel
                  </button>
                  {!newScriptTitle.trim() || !newScriptBody.trim() ? (
                    <p className="text-xs text-[var(--brand-muted)]">
                      Enter both a script title and body to create.
                    </p>
                  ) : null}
                </div>
              </form>
            ) : null}

            {displayedScripts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--brand-border)] p-6 text-center text-sm text-[var(--brand-muted)]">
                <p>
                  {scriptQuery
                    ? "No call scripts match your search."
                    : `No ${showArchivedScripts ? "" : "active "}scripts for this mode yet. Create a script so callers have talking points during live sessions.`}
                </p>
                {canWrite && !scriptQuery ? (
                  <button
                    type="button"
                    onClick={() => setShowCreateScriptForm(true)}
                    className="mt-3 inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                  >
                    Create a call script
                  </button>
                ) : null}
              </div>
            ) : (
              <>
              <ul className="space-y-3">
                {displayedScripts.map((script) => {
                  const isEditing = editingScriptId === script.id;
                  const isVersionsOpen = expandedVersionsId === script.id;
                  const versions = versionsCache[script.id];
                  return (
                    <li
                      key={script.id}
                      className="rounded-xl border border-[var(--brand-border)] bg-white p-4"
                    >
                      {isEditing ? (
                        <div className="space-y-2.5">
                          <div>
                            <label
                              htmlFor={`edit-script-title-${script.id}`}
                              className="block text-xs font-semibold text-[var(--brand-ink)]"
                            >
                              Script Title
                            </label>
                            <input
                              id={`edit-script-title-${script.id}`}
                              value={editScriptTitle}
                              onChange={(e) => setEditScriptTitle(e.target.value)}
                              maxLength={120}
                              className="mt-1 min-h-[44px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor={`edit-script-body-${script.id}`}
                              className="block text-xs font-semibold text-[var(--brand-ink)]"
                            >
                              Script Body
                            </label>
                            <textarea
                              id={`edit-script-body-${script.id}`}
                              rows={4}
                              value={editScriptBody}
                              onChange={(e) => setEditScriptBody(e.target.value)}
                              maxLength={8000}
                              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={savingScriptId === script.id}
                              onClick={() =>
                                void handleSaveScriptEdit(script.id)
                              }
                              className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              {savingScriptId === script.id
                                ? "Saving..."
                                : "Save New Version"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingScriptId(null)}
                              className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-3.5 text-xs font-semibold"
                            >
                              Discard Changes
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-bold text-[var(--brand-ink)]">
                                  {script.title}
                                </h3>
                                <span className="rounded-full bg-[var(--brand-surface)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--brand-primary)]">
                                  v{script.current_version_number}
                                </span>
                                {script.status === "archived" ? (
                                  <span className="rounded-full border border-neutral-300 bg-neutral-100 px-2 py-0.5 text-[11px] font-bold text-neutral-700 uppercase">
                                    archived
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--brand-ink)]">
                                {script.current_body}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleToggleVersions(script.id)
                                }
                                className="min-h-[34px] rounded-lg border border-[var(--brand-border)] px-3 text-xs font-semibold hover:bg-[var(--brand-surface)]"
                              >
                                {isVersionsOpen ? "Hide History" : "Versions"}
                              </button>
                              {canWrite ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingScriptId(script.id);
                                    setEditScriptTitle(script.title);
                                    setEditScriptBody(script.current_body);
                                  }}
                                  className="min-h-[34px] rounded-lg border border-[var(--brand-border)] px-3 text-xs font-semibold hover:bg-[var(--brand-surface)]"
                                >
                                  Edit
                                </button>
                              ) : null}
                              {canArchiveScript ? (
                                <button
                                  type="button"
                                  disabled={savingScriptId === script.id}
                                  onClick={() =>
                                    void handleToggleArchiveScript(script)
                                  }
                                  className="min-h-[34px] rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-xs font-semibold text-neutral-800 disabled:opacity-50"
                                >
                                  {script.status === "active"
                                    ? "Archive"
                                    : "Restore"}
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {isVersionsOpen ? (
                            <div className="mt-3 space-y-2 border-t border-[var(--brand-border)] pt-3">
                              {loadingVersionsId === script.id ? (
                                <p className="text-xs text-[var(--brand-muted)]">
                                  Loading version history…
                                </p>
                              ) : (versions ?? []).length === 0 ? (
                                <p className="text-xs text-[var(--brand-muted)]">
                                  No version records found.
                                </p>
                              ) : (
                                (versions ?? []).map((v) => (
                                  <div
                                    key={v.id}
                                    className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-2.5 text-xs"
                                  >
                                    <p className="font-mono font-bold text-[var(--brand-primary)]">
                                      v{v.version_number}
                                    </p>
                                    <p className="mt-1 whitespace-pre-wrap text-[var(--brand-ink)]">
                                      {v.body}
                                    </p>
                                  </div>
                                ))
                              )}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {visibleScripts.length > visibleScriptsCount ? (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setVisibleScriptsCount((prev) => prev + 15)}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  >
                    Show more scripts ({visibleScripts.length - visibleScriptsCount} remaining)
                  </button>
                </div>
              ) : null}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
