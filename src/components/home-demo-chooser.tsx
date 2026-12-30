"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TaroMark } from "@/components/brand";

/**
 * Lightweight "Try the live demo" chooser letting visitors pick between
 * Volunteer view (public demo hub) and Organizer view (free workspace with
 * sample data — avoiding a dead-end login wall for unauthenticated visitors).
 */
export function HomeDemoChooser() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <div className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex min-h-[52px] items-center gap-2 rounded-full border-2 border-[var(--brand-surface)]/70 bg-transparent px-7 text-base font-extrabold text-[var(--brand-canvas)] transition-colors hover:bg-white/10"
      >
        Try the live demo
        <span aria-hidden="true" className="text-xs">
          {open ? "▲" : "▾"}
        </span>
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1426]/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Choose a demo view"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-3xl border-2 border-[var(--brand-border)] bg-white p-6 text-left text-[var(--brand-ink)] shadow-xl sm:p-7"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)]">
                  <TaroMark variant="primary" height={28} decorative />
                </span>
                <div>
                  <h3 className="font-display text-2xl leading-tight font-extrabold text-[var(--brand-primary-hover)]">
                    Pick how you want to explore
                  </h3>
                  <p className="text-xs font-semibold text-[var(--brand-muted)]">
                    See Taro as a neighbor signing up or as an organizer running shifts.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close demo chooser"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--brand-border)] text-xs font-bold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              >
                ✕
              </button>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <Link
                href="/maple-valley-neighbors"
                onClick={() => setOpen(false)}
                className="flex flex-col justify-between rounded-2xl border-2 border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)]/60 p-4 transition-colors hover:border-[var(--brand-accent)]"
              >
                <div>
                  <p className="text-xs font-extrabold tracking-wider text-[var(--brand-accent)] uppercase">
                    Volunteer view
                  </p>
                  <p className="mt-1 text-base font-extrabold text-[var(--brand-ink)]">
                    Maple Valley Neighbors
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--brand-muted)]">
                    Browse upcoming shifts and test the RSVP page — no account needed.
                  </p>
                </div>
                <span className="mt-4 inline-flex min-h-[38px] items-center justify-center rounded-full bg-[var(--brand-accent)] px-4 text-xs font-extrabold text-white">
                  Open public hub →
                </span>
              </Link>

              <div className="flex flex-col justify-between rounded-2xl border-2 border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <div>
                  <p className="text-xs font-extrabold tracking-wider text-[var(--brand-primary)] uppercase">
                    Organizer view
                  </p>
                  <p className="mt-1 text-base font-extrabold text-[var(--brand-ink)]">
                    Free sample workspace
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--brand-muted)]">
                    Spin up your own free workspace pre-loaded with sample events and neighbors in about a minute.
                  </p>
                </div>
                <div className="mt-4 space-y-2">
                  <Link
                    href="/get-started"
                    onClick={() => setOpen(false)}
                    className="inline-flex min-h-[38px] w-full items-center justify-center rounded-full bg-[var(--brand-primary)] px-4 text-xs font-extrabold text-white hover:bg-[var(--brand-primary-hover)]"
                  >
                    Start with sample data →
                  </Link>
                  <Link
                    href="/login?next=/app/maple-valley-neighbors"
                    onClick={() => setOpen(false)}
                    className="block text-center text-[11px] font-bold text-[var(--brand-primary)] hover:underline"
                  >
                    Already have a workspace? Sign in
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
