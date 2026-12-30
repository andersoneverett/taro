import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Your Workspaces",
};
import { TaroLogo } from "@/components/brand";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface AppIndexPageProps {
  searchParams: Promise<{ switch?: string }>;
}

export default async function AppIndexPage({
  searchParams,
}: AppIndexPageProps) {
  const params = await searchParams;
  const isSwitchMode = params.switch === "1";

  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect("/login?next=/app");
  }
  if (auth.requiresMfa && auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, "/app"));
  }
  if (auth.memberships.length === 1 && !isSwitchMode) {
    redirect(`/app/${auth.memberships[0]!.org.slug}`);
  }
  if (auth.memberships.length === 0 && auth.isPlatformAdmin && !isSwitchMode) {
    redirect("/admin");
  }
  if (auth.memberships.length === 0 && !auth.isPlatformAdmin && !isSwitchMode) {
    const activeAccounts = auth.personAccounts.filter(
      (pa) => pa.org.status === "active",
    );
    if (activeAccounts.length === 1) {
      redirect(`/app/${activeAccounts[0]!.org.slug}/me`);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--brand-canvas)] px-6 py-12">
      <div className="w-full max-w-2xl">
        <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="mb-2">
                  <TaroLogo variant="horizontal" height={28} />
                </div>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
                  Select a campaign workspace
                </h1>
                {auth.memberships.length > 0 ? (
                  <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                    {auth.memberships.length}{" "}
                    {auth.memberships.length === 1 ? "workspace" : "workspaces"}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/get-started"
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-3.5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                >
                  + Start another workspace
                </Link>
                {auth.isPlatformAdmin ? (
                  <Link
                    href="/admin"
                    className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-border)]/40"
                  >
                    Operator Console
                  </Link>
                ) : null}
              </div>
            </div>

            {auth.memberships.length === 0 && auth.personAccounts.length === 0 ? (
              <div className="mt-6 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-8 text-center">
                <p className="text-sm font-medium text-[var(--brand-ink)]">
                  No workspaces assigned yet
                </p>
                <p className="mt-1 text-sm text-[var(--brand-muted)]">
                  Ask an organization administrator to invite your email.
                </p>
              </div>
            ) : null}

            {auth.memberships.length > 0 ? (
              <ul className="mt-6 space-y-3">
                {auth.memberships.map((m) => (
                  <li key={m.membershipId}>
                    <Link
                      href={`/app/${m.org.slug}`}
                      className="flex items-center justify-between gap-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-4 transition-colors hover:border-[var(--brand-primary)]/50 hover:bg-[var(--brand-surface)]"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        <span
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white shadow-sm"
                          style={{ backgroundColor: m.org.brand_color }}
                          aria-hidden="true"
                        >
                          {m.org.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-[var(--brand-ink)]">
                            {m.org.name}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--brand-muted)]">
                            <span className="font-mono">/{m.org.slug}</span>
                            <span className="inline-flex rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--brand-primary)] uppercase border border-[var(--brand-border)]">
                              {m.role}
                            </span>
                            {m.org.status === "suspended" ? (
                              <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950 uppercase">
                                suspended
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-sm font-semibold text-[var(--brand-primary)]">
                        Open →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}

            {auth.personAccounts.length > 0 ? (
              <div className="mt-8">
                <h2 className="text-xs font-bold tracking-widest text-[var(--brand-muted)] uppercase">
                  Your Supporter Portals
                </h2>
                <ul className="mt-3 space-y-2.5">
                  {auth.personAccounts.map((pa) => (
                    <li key={pa.personAccountId}>
                      <Link
                        href={`/app/${pa.org.slug}/me`}
                        className="flex items-center justify-between gap-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3.5 transition-colors hover:border-[var(--brand-primary)]/50 hover:bg-[var(--brand-surface)]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white shadow-sm"
                            style={{ backgroundColor: pa.org.brand_color }}
                            aria-hidden="true"
                          >
                            {pa.org.name.slice(0, 1).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[var(--brand-ink)]">
                              {pa.org.name}
                            </p>
                            <p className="text-xs text-[var(--brand-muted)]">
                              Supporter Impact Portal
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 text-sm font-semibold text-[var(--brand-primary)]">
                          View →
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
