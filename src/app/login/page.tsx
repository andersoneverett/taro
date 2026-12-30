import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Organizer Sign In",
};
import { TaroLogo, TaroMark } from "@/components/brand";
import { LoginForm } from "@/components/login-form";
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

  return (
    <div className="taro-dot-grid flex min-h-screen flex-col">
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
              ← Back to Taro
            </Link>
          </div>

          <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
            <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
            <div className="p-7 sm:p-8">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
                    Organizer Sign In
                  </p>
                  <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-primary-hover)]">
                    Sign in to your workspace
                  </h1>
                </div>
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)]">
                  <TaroMark variant="primary" height={28} decorative />
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
                Enter your email to receive a one-time sign-in link.
              </p>
              <LoginForm initialError={params.error} />

              <p className="mt-5 text-center text-xs text-[var(--brand-muted)]">
                Starting a new campaign?{" "}
                <Link
                  href="/get-started"
                  className="font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  Get started free →
                </Link>
              </p>
            </div>
          </section>

          <p className="mt-5 text-center text-sm text-[var(--brand-muted)]">
            Volunteering for a campaign?{" "}
            <Link
              href="/me"
              className="font-semibold text-[var(--brand-primary)] hover:underline"
            >
              View your shifts →
            </Link>
          </p>
        </div>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-4 text-xs text-[var(--brand-muted)]">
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
