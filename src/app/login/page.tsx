import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Sign In",
};
import { TaroLogo } from "@/components/brand";
import { LoginForm } from "@/components/login-form";
import { SupporterAccessForm } from "@/components/supporter-access-form";
import { postLoginDestination, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface LoginPageProps {
  searchParams: Promise<{ error?: string; next?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const authState = await resolveAuthState(supabase);

  if (authState) {
    redirect(postLoginDestination(authState, params.next));
  }

  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <main className="flex flex-1 flex-col items-center justify-center px-6 py-10">
        <div className="w-full max-w-md">
          <div className="mb-5 flex items-center justify-between gap-4">
            <Link
              href="/"
              aria-label="Taro home"
              className="inline-flex items-center"
            >
              <TaroLogo variant="horizontal" height={34} priority />
            </Link>
            <Link
              href="/"
              className="text-sm font-semibold text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              ← Back to Taro home
            </Link>
          </div>

          <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
            <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
            <div className="p-7 sm:p-8">
              <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
                Organizer Access
              </p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
                Sign in to your workspace.
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
                Access is invite-only. Enter your email to receive a one-time
                sign-in link.
              </p>
              <LoginForm initialError={params.error} />

              <div className="mt-5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3.5 text-xs leading-relaxed text-[var(--brand-muted)]">
                <p className="font-semibold text-[var(--brand-ink)]">
                  Didn&apos;t get your sign-in email?
                </p>
                <p className="mt-1">
                  Sign-in links expire after a short window for security. Check
                  your spam or promotions folder, or enter your email above to
                  request a fresh link.
                </p>
              </div>

              <p className="mt-4 text-center text-xs text-[var(--brand-muted)]">
                Need a workspace for your campaign?{" "}
                <Link
                  href="/request-access"
                  className="font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  Request pilot access →
                </Link>
              </p>
            </div>
          </section>

          <section className="mt-5 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
            <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Returning Volunteers &amp; Supporters
            </p>
            <h2 className="mt-1 text-base font-bold text-[var(--brand-ink)]">
              View your shifts and impact
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--brand-muted)]">
              You never need an account to RSVP. If you&apos;ve volunteered with a
              campaign on Taro and want a sign-in link to your supporter portal,
              enter the campaign&apos;s workspace slug and your email below.
            </p>
            <SupporterAccessForm turnstileSiteKey={turnstileSiteKey} />
          </section>
        </div>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-4 text-xs text-[var(--brand-muted)]">
          <span>Taro — Volunteer events and field operations for local campaigns.</span>
          <div className="flex items-center gap-4 font-semibold">
            <Link href="/privacy" className="hover:text-[var(--brand-ink)] hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-[var(--brand-ink)] hover:underline">
              Terms
            </Link>
            <Link href="/request-access" className="hover:text-[var(--brand-ink)] hover:underline">
              Request access
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
