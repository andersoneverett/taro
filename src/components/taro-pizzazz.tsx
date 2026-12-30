"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { TaroMark } from "@/components/brand";
import { ReportProblemModal } from "@/components/report-problem-modal";

interface TaroEmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
}

export function TaroEmptyState({
  title,
  description,
  action,
  secondaryAction,
  compact = false,
}: TaroEmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)]/55 text-center ${
        compact ? "px-6 py-7" : "px-6 py-10"
      }`}
    >
      <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--brand-accent-border)] bg-white shadow-sm">
        <TaroMark variant="primary" height={36} decorative />
      </div>
      <h3 className="font-display text-lg font-extrabold text-[var(--brand-primary-hover)]">
        {title}
      </h3>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-[var(--brand-muted)]">
        {description}
      </p>
      {action || secondaryAction ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}

interface ProgressPearlsProps {
  total: number;
  completed: number;
  label?: string;
}

export function ProgressPearls({ total, completed, label }: ProgressPearlsProps) {
  const safeTotal = Math.max(0, Math.min(total, 12));
  const safeCompleted = Math.max(0, Math.min(completed, safeTotal));
  return (
    <div className="flex items-center gap-2">
      <div
        className="flex items-center gap-1.5"
        role="progressbar"
        aria-valuenow={safeCompleted}
        aria-valuemin={0}
        aria-valuemax={safeTotal}
        aria-label={label ?? `${safeCompleted} of ${safeTotal} complete`}
      >
        {Array.from({ length: safeTotal }).map((_, idx) => {
          const filled = idx < safeCompleted;
          return (
            <span
              key={idx}
              aria-hidden="true"
              className={`h-2.5 w-2.5 rounded-full border transition-colors ${
                filled
                  ? "border-[var(--brand-primary)] bg-[var(--brand-primary)]"
                  : "border-[var(--brand-border-strong)] bg-[var(--brand-surface)]"
              }`}
            />
          );
        })}
      </div>
      {label ? (
        <span className="text-xs font-semibold text-[var(--brand-muted)]">
          {label}
        </span>
      ) : null}
    </div>
  );
}

interface BobaCelebrationBurstProps {
  active: boolean;
  label?: string;
}

const PEARL_OFFSETS = [
  { x: "-28px", y: "-26px", color: "#5B3E8C" },
  { x: "26px", y: "-30px", color: "#2E6F5E" },
  { x: "-38px", y: "-4px", color: "#C4A7E7" },
  { x: "38px", y: "-6px", color: "#5B3E8C" },
  { x: "-14px", y: "-38px", color: "#2E6F5E" },
  { x: "14px", y: "-36px", color: "#D8CCE8" },
];

/**
 * Playful boba pearl edge burst that never overlaps recap text and respects
 * prefers-reduced-motion cleanly (D6).
 */
export function BobaCelebrationBurst({ active, label }: BobaCelebrationBurstProps) {
  if (!active) return null;
  return (
    <div
      className="pointer-events-none absolute top-3 right-5 z-0 h-14 w-20"
      aria-live="polite"
    >
      <div className="relative h-full w-full motion-reduce:hidden" aria-hidden="true">
        {PEARL_OFFSETS.map((pearl, idx) => (
          <span
            key={idx}
            className="absolute top-1/2 left-1/2 h-2.5 w-2.5 rounded-full opacity-80 transition-all duration-500"
            style={{
              backgroundColor: pearl.color,
              transform: `translate(${pearl.x}, ${pearl.y}) scale(0.95)`,
            }}
          />
        ))}
      </div>
      {label ? (
        <span className="sr-only">{label}</span>
      ) : null}
    </div>
  );
}

function getContextualTip(pathname: string): string {
  if (pathname.includes("/calling/")) {
    return "Tip: Your notes and disposition draft auto-save if you refresh on mobile.";
  }
  if (pathname.includes("/calling")) {
    return "Tip: Pick a segment when creating a session to queue everyone in one step.";
  }
  if (pathname.includes("/events/")) {
    return "Tip: Mint a private host link on Check-In so a volunteer lead can track attendance.";
  }
  if (pathname.includes("/events")) {
    return "Tip: Turn on shift waitlists so canceled spots auto-promote the next volunteer.";
  }
  if (pathname.includes("/people/import")) {
    return "Tip: Imports never clear existing opt-outs or Do Not Contact flags.";
  }
  if (pathname.includes("/people/duplicates")) {
    return "Tip: Merging preserves old unsubscribe and referral links automatically.";
  }
  if (pathname.includes("/people")) {
    return "Tip: Use the follow-up queue tab to see everyone due for an outreach touch today.";
  }
  if (pathname.includes("/broadcasts")) {
    return "Tip: Send yourself a test email first to double-check links and disclosures.";
  }
  if (pathname.includes("/settings")) {
    return "Tip: Download a full backup file of your workspace anytime from General settings.";
  }
  return "Tip: Share your evergreen /join link to grow your volunteer list between events.";
}

interface TaroMascotHelperProps {
  orgSlug: string;
}

export function TaroMascotHelper({ orgSlug }: TaroMascotHelperProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [burstActive, setBurstActive] = useState(false);

  useEffect(() => {
    if (!burstActive) return;
    const t = window.setTimeout(() => setBurstActive(false), 900);
    return () => window.clearTimeout(t);
  }, [burstActive]);

  const tip = getContextualTip(pathname);

  return (
    <>
      <div className="fixed right-4 bottom-4 z-30 flex flex-col items-end gap-2">
        {open ? (
          <div
            role="dialog"
            aria-label="Taro helper menu"
            className="w-72 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-display text-sm font-extrabold text-[var(--brand-primary-hover)]">
                Need a hand?
              </p>
              <button
                type="button"
                aria-label="Close helper menu"
                onClick={() => setOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--brand-border)] text-xs text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              >
                ✕
              </button>
            </div>
            <p className="mt-2 rounded-xl bg-[var(--brand-canvas)] p-2.5 text-xs leading-relaxed text-[var(--brand-muted)]">
              {tip}
            </p>
            <div className="mt-3 flex flex-col gap-1.5">
              <Link
                href="/docs"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Open Docs →
              </Link>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setReportOpen(true);
                }}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-left text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Report a problem
              </button>
            </div>
          </div>
        ) : null}

        <div className="relative">
          <div className="absolute top-1 left-1/2 -translate-x-1/2">
            <BobaCelebrationBurst active={burstActive} label="Pop!" />
          </div>
          <button
            type="button"
            aria-expanded={open}
            aria-label="Open Taro helper"
            onClick={() => {
              setBurstActive(true);
              setOpen((prev) => !prev);
            }}
            className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-[var(--brand-border-strong)] bg-white shadow-md transition-transform hover:-translate-y-0.5 active:scale-95"
          >
            <TaroMark variant="primary" height={30} decorative />
          </button>
        </div>
      </div>

      <ReportProblemModal
        orgSlug={orgSlug}
        open={reportOpen}
        onClose={() => setReportOpen(false)}
      />
    </>
  );
}
