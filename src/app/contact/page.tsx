import type { Metadata } from "next";
import Link from "next/link";
import { TaroLogo } from "@/components/brand";
import { ContactForm } from "@/components/contact-form";

export const metadata: Metadata = {
  title: "Contact",
  description:
    "Questions, privacy requests, or beta email limit increases for Taro.",
};

export default function ContactPage() {
  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3.5">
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
              href="/get-started"
              className="inline-flex min-h-[38px] items-center rounded-full bg-[var(--brand-primary)] px-4 text-white hover:bg-[var(--brand-primary-hover)]"
            >
              Get started free
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-12">
        <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-6 sm:p-8">
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Contact Taro
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Send us a message
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              Questions about setting up your workspace, privacy requests, or
              higher beta broadcast caps? Write to us below. Support messages
              are kept for up to 180 days.
            </p>
            <ContactForm turnstileSiteKey={turnstileSiteKey} />
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-[var(--brand-muted)]">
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
          </div>
        </div>
      </footer>
    </div>
  );
}
