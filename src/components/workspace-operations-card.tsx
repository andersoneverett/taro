"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

interface WorkspaceOperationsCardProps {
  orgSlug: string;
  orgStatus: "active" | "paused" | "suspended" | "deleted";
  hasSampleData: boolean;
  purgeAfter: string | null;
  isReadOnlyPlatformAdmin: boolean;
}

export function WorkspaceOperationsCard({
  orgSlug,
  orgStatus,
  hasSampleData: initialHasSampleData,
  purgeAfter,
  isReadOnlyPlatformAdmin,
}: WorkspaceOperationsCardProps) {
  const router = useRouter();
  const [status, setStatus] = useState(orgStatus);
  const [hasSampleData, setHasSampleData] = useState(initialHasSampleData);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [typedSlug, setTypedSlug] = useState("");

  async function handleClearSampleData() {
    setBusy("sample");
    setMessage(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/sample-data/clear`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        error?: string;
        deleted_events?: number;
        deleted_people?: number;
        kept_events?: number;
        kept_people?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Could not clear sample data right now.");
        return;
      }
      setHasSampleData(false);
      setMessage(
        `Sample data cleared: removed ${data.deleted_events ?? 0} sample events and ${data.deleted_people ?? 0} sample neighbors. Kept ${data.kept_events ?? 0} edited or active events and ${data.kept_people ?? 0} edited or active neighbors.`,
      );
      router.refresh();
    } catch {
      setError("Network error while clearing sample data.");
    } finally {
      setBusy(null);
    }
  }

  async function handleLifecycle(targetState: "active" | "paused" | "deleted") {
    setBusy(targetState);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/lifecycle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            target_state: targetState,
            ...(targetState === "deleted" ? { typed_slug: typedSlug.trim() } : {}),
          }),
        },
      );
      const data = (await res.json()) as { error?: string; status?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not update workspace status.");
        return;
      }
      setStatus(targetState);
      if (targetState === "deleted") {
        setShowDeleteConfirm(false);
        setTypedSlug("");
        setMessage(
          "Workspace scheduled for deletion. It is retained read-only for 30 days before permanent removal.",
        );
      } else if (targetState === "paused") {
        setMessage(
          "Workspace paused. Public signups are disabled and queued emails have been canceled.",
        );
      } else {
        setMessage("Workspace resumed and active again.");
      }
      router.refresh();
    } catch {
      setError("Network error while updating workspace status.");
    } finally {
      setBusy(null);
    }
  }

  if (isReadOnlyPlatformAdmin) {
    return null;
  }

  return (
    <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
      <h2 className="text-lg font-bold text-[var(--brand-ink)]">
        Workspace Operations
      </h2>
      <p className="mt-1 text-sm text-[var(--brand-muted)]">
        Export a full snapshot of your workspace data, clear untouched sample
        records, or manage workspace availability.
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950"
        >
          {error}
        </p>
      ) : null}

      {message ? (
        <p
          role="status"
          className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          {message}
        </p>
      ) : null}

      <div className="mt-6 space-y-4">
        {/* Full Export */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
          <div>
            <p className="text-sm font-semibold text-[var(--brand-ink)]">
              Full backup file
            </p>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              Download a complete copy of your workspace records and counts.
              Private login keys and security tokens are left out for your
              safety.
            </p>
          </div>
          <a
            href={`/api/orgs/${encodeURIComponent(orgSlug)}/export`}
            download
            className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Download backup
          </a>
        </div>

        {/* Clear Sample Data */}
        {status === "active" ? (
          hasSampleData ? (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <div>
                <p className="text-sm font-semibold text-[var(--brand-ink)]">
                  Sample starter data
                </p>
                <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                  Removes only untouched sample events and neighbors. Anything
                  you edited or that received a real RSVP is kept safely.
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleClearSampleData}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
              >
                {busy === "sample" ? "Clearing..." : "Clear Sample Data"}
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <p className="text-sm font-semibold text-[var(--brand-ink)]">
                Sample starter data
              </p>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                No untouched sample rows remain in this workspace. (Local demo
                data is reset via the demo seed script.)
              </p>
            </div>
          )
        ) : null}

        {/* Pause / Resume */}
        {status === "active" || status === "paused" ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <div>
              <p className="text-sm font-semibold text-[var(--brand-ink)]">
                {status === "paused" ? "Resume workspace" : "Pause workspace"}
              </p>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                {status === "paused"
                  ? "Re-enable public event pages and organizer editing. Previously canceled mail will not re-send."
                  : "Temporarily close public RSVPs, cancel queued emails, and make the workspace read-only. Unsubscribe and RSVP-cancel links keep working."}
              </p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                handleLifecycle(status === "paused" ? "active" : "paused")
              }
              className="inline-flex min-h-[40px] items-center rounded-lg border border-amber-400 bg-amber-50 px-4 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60"
            >
              {busy === "paused"
                ? "Pausing..."
                : busy === "active"
                  ? "Resuming..."
                  : status === "paused"
                    ? "Resume Workspace"
                    : "Pause Workspace"}
            </button>
          </div>
        ) : null}

        {/* Delete Workspace */}
        <div className="rounded-xl border border-red-200 bg-red-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-red-950">
                Delete workspace
              </p>
              <p className="mt-0.5 text-xs text-red-900/80">
                {status === "deleted"
                  ? `Scheduled for deletion${purgeAfter ? ` after ${new Date(purgeAfter).toLocaleDateString("en-US")}` : " (30-day retention window)"}. Unsubscribe and RSVP-cancel links stay active during retention.`
                  : "Cancels queued emails, revokes host links, and marks this workspace read-only for 30 days before permanent purge. Handles are never recycled."}
              </p>
            </div>
            {status !== "deleted" && !showDeleteConfirm ? (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-red-400 bg-white px-4 text-sm font-semibold text-red-800 hover:bg-red-100"
              >
                Delete Workspace
              </button>
            ) : null}
          </div>

          {showDeleteConfirm && status !== "deleted" ? (
            <div className="mt-4 space-y-3 border-t border-red-200 pt-4">
              <label
                htmlFor="delete-workspace-slug"
                className="block text-xs font-semibold text-red-950"
              >
                Type <span className="font-mono">{orgSlug}</span> to confirm
                deletion
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="delete-workspace-slug"
                  type="text"
                  value={typedSlug}
                  onChange={(e) => setTypedSlug(e.target.value)}
                  placeholder={orgSlug}
                  className="min-h-[40px] w-full max-w-xs rounded-lg border border-red-300 bg-white px-3 font-mono text-sm text-[var(--brand-ink)] focus:border-red-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={typedSlug.trim() !== orgSlug || busy !== null}
                  onClick={() => handleLifecycle("deleted")}
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                >
                  {busy === "deleted" ? "Deleting..." : "Confirm Delete"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDeleteConfirm(false);
                    setTypedSlug("");
                  }}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
