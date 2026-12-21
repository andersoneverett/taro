import Link from "next/link";
import { redirect } from "next/navigation";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export default async function AppIndexPage() {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect("/login?next=/app");
  }
  if (auth.requiresMfa && auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, "/app"));
  }
  if (auth.memberships.length === 1) {
    redirect(`/app/${auth.memberships[0]!.org.slug}`);
  }
  if (auth.memberships.length === 0 && auth.isPlatformAdmin) {
    redirect("/admin");
  }

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-12">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              AllPolitics
            </p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              Select a campaign workspace
            </h1>
          </div>
          {auth.isPlatformAdmin ? (
            <Link
              href="/admin"
              className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 py-2 text-sm font-medium text-[var(--brand-primary)]"
            >
              Operator Console
            </Link>
          ) : null}
        </div>

        {auth.memberships.length === 0 ? (
          <p className="mt-6 text-sm text-[var(--brand-muted)]">
            Your account is not assigned to any organization yet. Ask an
            administrator to invite you.
          </p>
        ) : (
          <ul className="mt-6 space-y-3">
            {auth.memberships.map((m) => (
              <li key={m.membershipId}>
                <Link
                  href={`/app/${m.org.slug}`}
                  className="flex items-center justify-between rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3.5 transition-colors hover:bg-[var(--brand-surface)]"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className="inline-block h-3.5 w-3.5 rounded-full"
                      style={{ backgroundColor: m.org.brand_color }}
                      aria-hidden="true"
                    />
                    <div>
                      <p className="font-semibold text-[var(--brand-ink)]">
                        {m.org.name}
                      </p>
                      <p className="text-xs text-[var(--brand-muted)]">
                        /{m.org.slug} · {m.role}
                        {m.org.status === "suspended" ? " · suspended" : ""}
                      </p>
                    </div>
                  </div>
                  <span className="text-sm font-medium text-[var(--brand-primary)]">
                    Open →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
