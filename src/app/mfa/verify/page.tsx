import { redirect } from "next/navigation";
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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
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
      </section>
    </main>
  );
}
