import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Set Up Authenticator App",
};
import { TaroLogo } from "@/components/brand";
import { MfaSetupForm } from "@/components/mfa-forms";
import { postLoginDestination, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface MfaSetupPageProps {
  searchParams: Promise<{ next?: string }>;
}

export default async function MfaSetupPage({ searchParams }: MfaSetupPageProps) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect("/login");
  }
  if (auth.aal === "aal2") {
    redirect(postLoginDestination(auth, params.next));
  }
  if (auth.hasVerifiedTotp) {
    const target = params.next
      ? `/mfa/verify?next=${encodeURIComponent(params.next)}`
      : "/mfa/verify";
    redirect(target);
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
              Security Setup
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
              Set up two-factor authentication
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              Workspace admins, platform operators, and organizers with Call
              Time access require an authenticator app (2FA). Scan the QR code with your
              authenticator app and enter the 6-digit code.
            </p>
            <MfaSetupForm next={params.next} />
          </div>
        </section>
      </div>
    </main>
  );
}
