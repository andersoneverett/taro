import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How Taro handles volunteer, supporter, and organizer information during open beta.",
};

export default function PrivacyPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home">
            <TaroLogo variant="horizontal" height={34} priority />
          </Link>
          <div className="flex items-center gap-4 text-sm font-semibold">
            <Link
              href="/docs"
              className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              Docs
            </Link>
            <Link
              href="/"
              className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              ← Back to Taro
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
        <article className="space-y-6 rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Open Beta Privacy Policy
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Privacy Policy
            </h1>
            <p className="mt-2 text-xs text-[var(--brand-muted)]">
              Effective December 2026
            </p>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Workspace data isolation</h2>
            <p className="text-[var(--brand-muted)]">
              Volunteer RSVPs, supporter records, call logs, and field activity
              submitted to a campaign workspace belong to that campaign. Each
              workspace is strictly isolated at the database level. Taro does
              not sell, rent, or cross-share supporter lists between campaigns.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Volunteer emails, location &amp; opt-outs</h2>
            <p className="text-[var(--brand-muted)]">
              When you RSVP for a shift, your contact details are used to send
              confirmations, shift changes, and optional reminder emails. Event
              reminder opt-outs and campaign broadcast opt-outs are tracked
              independently, and every email includes a one-click unsubscribe
              link. Private event street addresses and virtual join links are
              masked on public pages and shared only after RSVP.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Retention &amp; deletion</h2>
            <p className="text-[var(--brand-muted)]">
              Workspace administrators can export their records at any time in
              Settings. Deleted workspaces remain read-only for 30 days before
              permanent purge so accidental deletions can be reviewed and
              unsubscribe/RSVP-cancel links continue to work during the
              retention window. Messages sent through the contact form or
              in-app problem reporter are retained for up to 180 days.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Uploaded images &amp; security</h2>
            <p className="text-[var(--brand-muted)]">
              Uploaded campaign logos and event hero images are re-encoded on
              our servers to strip EXIF and GPS metadata before public storage.
              Error monitoring strips private RSVP, host, and unsubscribe tokens,
              query strings, cookies, and request bodies.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Questions &amp; data requests</h2>
            <p className="text-[var(--brand-muted)]">
              For privacy questions or data requests, contact us via the{" "}
              <Link
                href="/contact"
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
