import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Verify Authenticator Code",
};
import { TaroLogo } from "@/components/brand";
import { MfaVerifyForm } from "@/components/mfa-forms";
import { postLoginDestination, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface MfaVerifyPageProps {
  searchParams: Promise<{ next?: string }>;
}

export default async function MfaVerifyPage({
  searchParams,
}: MfaVerifyPageProps) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect("/login");
  }
  if (auth.aal === "aal2") {
    redirect(postLoginDestination(auth, params.next));
  }
  if (!auth.hasVerifiedTotp) {
    const target = params.next
      ? `/mfa/setup?next=${encodeURIComponent(params.next)}`
      : "/mfa/setup";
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
              Two-Factor Verification
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
              Enter your authenticator code
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              Confirm the 6-digit code from your authenticator app to unlock
              administrator actions.
            </p>
            <MfaVerifyForm
              factorId={auth.verifiedTotpFactorIds[0]}
              next={params.next}
            />
          </div>
        </section>
      </div>
    </main>
  );
}
