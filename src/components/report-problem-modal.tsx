"use client";

import { usePathname } from "next/navigation";
import { useState, type FormEvent } from "react";

interface ReportProblemModalProps {
  orgSlug: string;
  open: boolean;
  onClose: () => void;
}

export function ReportProblemModal({
  orgSlug,
  open,
  onClose,
}: ReportProblemModalProps) {
  const pathname = usePathname();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  if (!open) {
    return null;
  }

  function handleClose() {
    setError(null);
    setSubmitted(false);
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/report-problem`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subject: subject.trim(),
            body: body.trim(),
            page_path: pathname,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not send your report right now.");
        return;
      }
      setSubmitted(true);
      setSubject("");
      setBody("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1426]/40 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-problem-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="report-problem-title"
              className="text-lg font-bold text-[var(--brand-ink)]"
            >
              Report a problem
            </h2>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Send a quick note to the Taro team. We include this page path so
              we can reproduce it faster.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close report a problem dialog"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--brand-border)] text-sm font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
          >
            ✕
          </button>
        </div>

        {submitted ? (
          <div className="mt-5 space-y-4">
            <p
              role="status"
              className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
            >
              Thanks — your note has been saved for our team. We&apos;ll follow
              up by email if we need more detail.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleClose}
                className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="report-problem-subject"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Summary
              </label>
              <input
                id="report-problem-subject"
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="What happened?"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="report-problem-body"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Details
              </label>
              <textarea
                id="report-problem-body"
                required
                rows={4}
                minLength={10}
                maxLength={4000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Share steps to reproduce or what you expected to happen."
                className="mt-1 w-full rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 py-2 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
              />
              <p className="mt-1 font-mono text-[11px] text-[var(--brand-muted)]">
                Page: {pathname}
              </p>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-950"
              >
                {error}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleClose}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
              >
                {submitting ? "Sending..." : "Send report"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
