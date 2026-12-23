"use client";

import Link from "next/link";
import { TaroLogo } from "@/components/brand";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--brand-canvas)] px-6 py-12 text-[var(--brand-ink)]">
      <div className="mb-6">
        <Link href="/" aria-label="Taro home">
          <TaroLogo variant="horizontal" height={34} />
        </Link>
      </div>
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="h-1.5 w-full bg-[var(--brand-primary)]" />
        <div className="p-8 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--brand-accent)]">
            Something went wrong
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
            We couldn&apos;t load this page
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[var(--brand-muted)]">
            An unexpected problem interrupted this page. Try loading it again,
            or head back to the home page.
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
        </div>
      </div>
    </main>
  );
}
