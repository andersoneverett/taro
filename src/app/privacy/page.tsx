import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";

export const metadata: Metadata = {
  title: "Privacy",
  description: "How Taro handles volunteer, supporter, and organizer information.",
};

export default function PrivacyPage() {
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
              Pilot Privacy Notice
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Privacy Policy
            </h1>
            <p className="mt-2 text-xs text-[var(--brand-muted)]">
              Invite-only pilot notice — full legal policy will be finalized prior to public launch.
            </p>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Workspace data isolation</h2>
            <p className="text-[var(--brand-muted)]">
              Volunteer RSVPs, supporter records, call logs, and field activity submitted to a
              campaign workspace belong to that campaign. Taro does not sell, rent, or cross-share
              supporter lists between campaigns.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Volunteer emails and opt-outs</h2>
            <p className="text-[var(--brand-muted)]">
              When you RSVP for a shift, your contact details are used to send confirmation,
              shift updates, and optional reminder emails. Every reminder email includes a one-click
              unsubscribe link, and every confirmation includes a private link to manage or cancel
              your RSVP without creating an account.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Questions</h2>
            <p className="text-[var(--brand-muted)]">
              For privacy questions or data requests during the pilot, contact us via the{" "}
              <Link
                href="/request-access"
                className="font-semibold text-[var(--brand-primary)] underline"
              >
                contact form
              </Link>
              .
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
