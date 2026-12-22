"use client";

import Link from "next/link";
import { PoweredByTaro } from "@/components/taro-logo";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--brand-canvas)] px-6 py-12 text-[var(--brand-ink)]">
      <div className="w-full max-w-md overflow-hidden rounded-[1.75rem] border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="h-1.5 w-full bg-[var(--brand-primary)]" />
        <div className="p-8 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--brand-accent)]">
            Something went wrong
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
            Unable to load this page
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[var(--brand-muted)]">
            We hit an unexpected error while loading this screen. Try again, or
            return home.
          </p>
          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={reset}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-primary-hover)]"
            >
              Try Again
            </button>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-5 text-sm font-semibold text-[var(--brand-ink)] transition-colors hover:bg-[var(--brand-border)]/40"
            >
              Back to Home
            </Link>
          </div>
          <div className="mt-7 border-t border-[var(--brand-border)] pt-5">
            <PoweredByTaro />
          </div>
        </div>
      </div>
    </main>
  );
}
