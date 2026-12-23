import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";
import { RequestAccessForm } from "@/components/request-access-form";

export const metadata: Metadata = {
  title: "Request Access",
  description:
    "Request an invite-only Taro workspace for your local campaign, club, or community organization.",
};

export default function RequestAccessPage() {
  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home">
            <TaroLogo variant="horizontal" height={34} priority />
          </Link>
          <div className="flex items-center gap-3 text-sm font-semibold">
            <Link
              href="/"
              className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              ← Back to Taro home
            </Link>
            <Link
              href="/login"
              className="rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 py-2 text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-12">
        <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-6 sm:p-8">
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Invite-Only Pilot
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Request access to Taro
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              Taro is onboarding local and down-ballot campaigns by invitation.
              Share a few details about your team and we&apos;ll follow up by email.
            </p>
            <RequestAccessForm turnstileSiteKey={turnstileSiteKey} />
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-[var(--brand-muted)]">
          <span>Taro — Volunteer events and field operations for local campaigns.</span>
          <div className="flex items-center gap-4 font-semibold">
            <Link href="/privacy" className="hover:text-[var(--brand-ink)] hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-[var(--brand-ink)] hover:underline">
              Terms
            </Link>
            <Link href="/login" className="hover:text-[var(--brand-ink)] hover:underline">
              Sign in
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
