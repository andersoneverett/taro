import { redirect } from "next/navigation";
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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
        <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
          AllPolitics
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
          Sign in to your campaign
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
          Access is invite-only. Enter your email to receive a one-time sign-in
          link.
        </p>
        <LoginForm initialError={params.error} />
      </section>
    </main>
  );
}
