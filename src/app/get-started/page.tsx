import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";
import { SelfServeSignupForm } from "@/components/self-serve-signup-form";

export const metadata: Metadata = {
  title: "Get Started Free",
  description:
    "Create a free open-beta Taro workspace for your grassroots campaign or community organization.",
};

function getBaseHostLabel(): string {
  const raw = process.env.APP_BASE_URL ?? "https://taro.org";
  try {
    return new URL(raw).hostname;
  } catch {
    return "taro.org";
  }
}

export default function GetStartedPage() {
  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
  const baseHostLabel = getBaseHostLabel();

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home" className="rounded-full">
            <TaroLogo variant="horizontal" height={34} priority />
          </Link>
          <div className="flex items-center gap-3 text-sm font-semibold">
            <Link
              href="/docs"
              className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              Docs
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-[38px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-12">
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
          {/* Left column — Free Open Beta value props */}
          <section className="space-y-6 lg:col-span-5 lg:pt-4">
            <p className="inline-flex rounded-full bg-[var(--brand-surface)] px-3.5 py-1.5 text-xs font-extrabold tracking-widest text-[var(--brand-primary-hover)] uppercase">
              Free Open Beta
            </p>
            <h1 className="text-4xl leading-tight font-extrabold tracking-tight text-[var(--brand-ink)] sm:text-5xl">
              Launch your campaign hub in minutes.
            </h1>
            <p className="text-base leading-relaxed text-[var(--brand-muted)]">
              Create your workspace right now — no sales call, no credit card,
              and no accounts required for volunteers who RSVP.
            </p>

            <ul className="space-y-3 text-sm font-semibold text-[var(--brand-ink)]">
              {[
                "Unlimited events, recurring series, and shift waitlists",
                "Volunteer host check-in links and printable QR sheets",
                "Supporter CRM, CSV import/export, and follow-up queue",
                "Calling sessions, Call Time, and custom reminder emails",
                "Volunteer portal with personal share kit and referral counts",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span
                    className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-accent)] text-xs text-white"
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-4 text-xs leading-relaxed text-[var(--brand-muted)]">
              <p className="font-semibold text-[var(--brand-ink)]">
                Fair-use beta email limits
              </p>
              <p className="mt-1">
                New workspaces start with 10 broadcast emails/day (plus
                transactional RSVP confirmations and reminders). Need more for a
                big turnout push?{" "}
                <Link
                  href="/contact"
                  className="font-semibold text-[var(--brand-primary)] underline"
                >
                  Send us a note
                </Link>
                .
              </p>
            </div>
          </section>

          {/* Right column — Self-serve signup form */}
          <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm lg:col-span-7">
            <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
            <div className="p-6 sm:p-8">
              <h2 className="text-xl font-bold text-[var(--brand-ink)]">
                Create your workspace
              </h2>
              <p className="mt-1 mb-6 text-sm text-[var(--brand-muted)]">
                We&apos;ll email you a link to confirm your address before
                provisioning your workspace.
              </p>
              <SelfServeSignupForm
                turnstileSiteKey={turnstileSiteKey}
                baseHostLabel={baseHostLabel}
              />
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-[var(--brand-muted)]">
          <span>Taro — Volunteer events and field operations for local campaigns.</span>
          <div className="flex items-center gap-4 font-semibold">
            <Link href="/docs" className="hover:text-[var(--brand-ink)] hover:underline">
              Docs
            </Link>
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
