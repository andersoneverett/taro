import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";

export const metadata: Metadata = {
  title: "Terms",
  description: "Pilot terms of use for Taro campaign workspaces.",
};

export default function TermsPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home">
            <TaroLogo variant="horizontal" height={34} priority />
          </Link>
          <Link
            href="/"
            className="text-sm font-semibold text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
          >
            ← Back to Taro home
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
        <article className="space-y-6 rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Invite-Only Pilot Terms
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Terms of Use
            </h1>
            <p className="mt-2 text-xs text-[var(--brand-muted)]">
              Pilot terms — formal terms of service will be finalized prior to general availability.
            </p>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Authorized campaign use</h2>
            <p className="text-[var(--brand-muted)]">
              Taro workspaces are provisioned by invitation for local campaigns, parties, and
              community organizations. Workspace administrators are responsible for complying with
              applicable election, privacy, and messaging laws when contacting volunteers and
              supporters.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Pilot availability</h2>
            <p className="text-[var(--brand-muted)]">
              During the invite-only pilot, workspace access and onboarding terms are arranged
              directly with each campaign. You may export your campaign&apos;s CSV data at any time.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Contact</h2>
            <p className="text-[var(--brand-muted)]">
              Questions about pilot terms or onboarding? Reach out through our{" "}
              <Link
                href="/request-access"
                className="font-semibold text-[var(--brand-primary)] underline"
              >
                request access page
              </Link>
              .
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
