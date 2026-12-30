import type { Metadata } from "next";
import Link from "next/link";
import { DocsHeader } from "@/components/docs-header";
import { DOC_ENTRIES } from "@/lib/docs";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Docs",
  description:
    "Guides for running events, shifts, calling sessions, supporter CRM, and broadcasts with Taro.",
};

export default function DocsIndexPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <DocsHeader />

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-12">
        <div className="max-w-2xl">
          <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
            Taro Documentation
          </p>
          <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-[var(--brand-ink)]">
            Guides for your campaign team
          </h1>
          <p className="mt-3 text-base text-[var(--brand-muted)]">
            Straightforward reference guides covering setup, events, calling,
            broadcasts, and supporter privacy.
          </p>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DOC_ENTRIES.map((doc) => (
            <Link
              key={doc.slug}
              href={`/docs/${doc.slug}`}
              className="flex flex-col justify-between rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm transition-colors hover:border-[var(--brand-primary)]"
            >
              <div>
                <h2 className="text-lg font-bold text-[var(--brand-ink)]">
                  {doc.title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
                  {doc.summary}
                </p>
              </div>
              <span className="mt-5 text-xs font-semibold text-[var(--brand-primary)]">
                Read guide →
              </span>
            </Link>
          ))}
        </div>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-[var(--brand-muted)]">
          <span>Taro — Volunteer events and field operations for local campaigns.</span>
          <div className="flex items-center gap-4 font-semibold">
            <Link href="/privacy" className="hover:text-[var(--brand-ink)] hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-[var(--brand-ink)] hover:underline">
              Terms
            </Link>
            <Link href="/contact" className="hover:text-[var(--brand-ink)] hover:underline">
              Contact
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
