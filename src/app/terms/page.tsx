import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";

export const metadata: Metadata = {
  title: "Terms of Use",
  description: "Open-beta terms of use for Taro campaign workspaces.",
};

export default function TermsPage() {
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
              Open Beta Terms
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Terms of Use
            </h1>
            <p className="mt-2 text-xs text-[var(--brand-muted)]">
              Effective December 2026
            </p>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Authorized campaign use</h2>
            <p className="text-[var(--brand-muted)]">
              Taro workspaces are provided for grassroots campaigns, parties,
              issue groups, and community organizations. Workspace
              administrators are responsible for complying with applicable
              election, disclosure, privacy, and messaging laws when contacting
              volunteers and supporters.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Email &amp; anti-abuse limits</h2>
            <p className="text-[var(--brand-muted)]">
              Open-beta workspaces include fair-use daily and monthly email
              caps (starting at 10 broadcast emails per day for new workspaces)
              to protect deliverability for every campaign. Unsolicited bulk
              email, spoofing, or ignoring opt-outs may result in workspace
              suspension.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Open-beta availability &amp; ownership</h2>
            <p className="text-[var(--brand-muted)]">
              You retain ownership of your campaign&apos;s data and may export
              records at any time. Workspace handles are permanently reserved
              and are not recycled after deletion. Taro is offered as-is during
              the free open beta with no uptime guarantee.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-[var(--brand-ink)]">
            <h2 className="text-lg font-bold">Contact</h2>
            <p className="text-[var(--brand-muted)]">
              Questions about these terms or beta limits? Reach out through our{" "}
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
