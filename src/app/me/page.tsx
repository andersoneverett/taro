import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { TaroLogo, TaroMark } from "@/components/brand";
import { MeLoginForm } from "@/components/me-login-form";
import { MeSignOutButton } from "@/components/me-sign-out-button";
import { resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Volunteer Sign In",
  description:
    "View your upcoming volunteer shifts, reschedule, and grab your share link.",
};

export default async function MePage() {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (auth) {
    // Tightening #3: Filter linked person_accounts to operational orgs ONLY.
    const linkedOrgIds = auth.personAccounts.map((pa) => pa.org.id);
    let operationalOrgs: Array<{
      id: string;
      slug: string;
      name: string;
      brand_color: string;
      logo_url: string | null;
    }> = [];

    if (linkedOrgIds.length > 0) {
      const admin = createSupabaseAdminClient();
      const { data: orgRows } = await admin
        .from("orgs")
        .select("id, slug, name, brand_color, logo_url")
        .in("id", linkedOrgIds)
        .eq("status", "active")
        .is("paused_at", null)
        .is("suspended_at", null)
        .is("deleted_at", null)
        .order("name", { ascending: true });
      operationalOrgs = orgRows ?? [];
    }

    if (operationalOrgs.length === 1) {
      redirect(`/app/${operationalOrgs[0]!.slug}/me`);
    }

    return (
      <div className="taro-dot-grid flex min-h-screen flex-col">
        <header className="border-b border-[var(--brand-border)] bg-white">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3.5">
            <Link href="/" aria-label="Taro home">
              <TaroLogo variant="horizontal" height={34} priority />
            </Link>
            <MeSignOutButton />
          </div>
        </header>

        <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-12">
          {operationalOrgs.length >= 2 ? (
            <section className="space-y-4">
              <div>
                <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
                  Your Campaigns
                </p>
                <h1 className="mt-1 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
                  Choose a volunteer portal
                </h1>
                <p className="mt-1 text-sm text-[var(--brand-muted)]">
                  Each campaign&apos;s shifts and preferences are kept separate.
                </p>
              </div>
              <ul className="grid gap-3">
                {operationalOrgs.map((org) => (
                  <li key={org.id}>
                    <Link
                      href={`/app/${org.slug}/me`}
                      className="flex items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm transition-colors hover:border-[var(--brand-primary)]"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        {org.logo_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={org.logo_url}
                            alt=""
                            aria-hidden="true"
                            className="h-10 w-10 shrink-0 rounded-xl border border-[var(--brand-border)] bg-white object-contain p-1"
                          />
                        ) : (
                          <span
                            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
                            style={{ backgroundColor: org.brand_color }}
                            aria-hidden="true"
                          >
                            {org.name.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-base font-bold text-[var(--brand-ink)]">
                            {org.name}
                          </p>
                          <p className="truncate text-xs text-[var(--brand-muted)]">
                            View shifts &amp; preferences
                          </p>
                        </div>
                      </div>
                      <span className="inline-flex min-h-[38px] shrink-0 items-center rounded-full bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white">
                        Open →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 text-center shadow-sm">
              <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
                No volunteer shifts linked yet
              </h1>
              <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--brand-muted)]">
                We couldn&apos;t find any active campaign volunteer records for{" "}
                <strong>{auth.email}</strong>. Sign up for a shift using a
                campaign&apos;s event link and your portal will appear here.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Link
                  href="/"
                  className="inline-flex min-h-[42px] items-center rounded-full bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                >
                  Back to Taro
                </Link>
              </div>
            </section>
          )}
        </main>
      </div>
    );
  }

  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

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
            <div className="h-1.5 bg-[var(--brand-accent)]" aria-hidden="true" />
            <div className="p-7 sm:p-8">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
                    Volunteer Access
                  </p>
                  <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-primary-hover)]">
                    View your shifts
                  </h1>
                </div>
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)]">
                  <TaroMark variant="primary" height={28} decorative />
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
                You never need an account to RSVP. Enter the email you used to
                sign up and we&apos;ll send a one-time link to manage your
                shifts and share kit.
              </p>
              <MeLoginForm turnstileSiteKey={turnstileSiteKey} />
            </div>
          </section>

          <p className="mt-5 text-center text-sm text-[var(--brand-muted)]">
            Running a campaign?{" "}
            <Link
              href="/login"
              className="font-semibold text-[var(--brand-primary)] hover:underline"
            >
              Organizer sign in →
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
