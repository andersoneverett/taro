import Link from "next/link";
import { redirect } from "next/navigation";
import { TaroLogo } from "@/components/brand";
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--brand-canvas)] px-6 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <Link
            href="/"
            aria-label="Taro home"
            className="inline-flex items-center"
          >
            <TaroLogo variant="horizontal" height={36} priority />
          </Link>
        </div>

        <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-8">
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Organizer Access
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
              Sign in to your workspace.
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              Access is invite-only. Enter your email to receive a one-time
              sign-in link. Links expire after a short window—check your spam
              folder if it doesn&apos;t arrive within a minute.
            </p>
            <LoginForm initialError={params.error} />
          </div>
        </section>

        <p className="mt-6 text-center text-xs text-[var(--brand-muted)]">
          Volunteering for an event? No account is needed—use your campaign&apos;s
          public event link to RSVP.
        </p>
      </div>
    </main>
  );
}
