import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgOverviewPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgOverviewPage({ params }: OrgOverviewPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, name, slug, brand_color, timezone, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  if (!membership) {
    redirect("/app");
  }

  const nowIso = new Date().toISOString();
  const [
    { count: publishedEventCount },
    { count: upcomingShiftCount },
    { count: activeRsvpCount },
  ] = await Promise.all([
    admin
      .from("events")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("status", "published"),
    admin
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .eq("status", "active")
      .gte("ends_at", nowIso),
    admin
      .from("rsvps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.id)
      .in("status", ["confirmed", "attended"]),
  ]);

  const kpis = [
    {
      label: "Published Events",
      value: publishedEventCount ?? 0,
      hint: "Live on your public page",
    },
    {
      label: "Upcoming Active Shifts",
      value: upcomingShiftCount ?? 0,
      hint: `In ${org.timezone}`,
    },
    {
      label: "Active RSVPs",
      value: activeRsvpCount ?? 0,
      hint: "Confirmed & attended",
    },
  ];

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div
          className="h-1.5"
          style={{ backgroundColor: org.brand_color }}
          aria-hidden="true"
        />
        <div className="flex flex-wrap items-start justify-between gap-4 p-6 sm:p-8">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Workspace Overview
            </p>
            <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              {org.name}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-[var(--brand-muted)]">
              <code className="rounded bg-[var(--brand-surface)] px-2 py-0.5 font-mono text-[var(--brand-primary)]">
                /{org.slug}
              </code>
              <span>·</span>
              <span>{org.timezone}</span>
              <span>·</span>
              <span
                className={`inline-flex rounded-full border px-2 py-0.5 font-semibold capitalize ${
                  org.status === "active"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-amber-300 bg-amber-100 text-amber-950"
                }`}
              >
                {org.status}
              </span>
            </div>
          </div>

          {org.status === "active" ? (
            <Link
              href={`/${org.slug}`}
              target="_blank"
              className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              View Public Page ↗
            </Link>
          ) : null}
        </div>
      </section>

      <section
        className="grid grid-cols-1 gap-4 sm:grid-cols-3"
        aria-label="Workspace metrics"
      >
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm"
          >
            <p className="text-xs font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
              {kpi.label}
            </p>
            <p className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              {kpi.value}
            </p>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">{kpi.hint}</p>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Quick Actions
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Link
            href={`/app/${org.slug}/events`}
            className="rounded-xl border border-[var(--brand-primary)]/30 bg-[var(--brand-surface)] p-4 transition-colors hover:border-[var(--brand-primary)]"
          >
            <p className="text-sm font-bold text-[var(--brand-primary)]">
              Manage Events &amp; Shifts →
            </p>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Create, duplicate, edit shifts, and run check-in.
            </p>
          </Link>

          {membership.role === "admin" ? (
            <>
              <Link
                href={`/app/${org.slug}/people`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  People &amp; CSV Export →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Search volunteer records and export full org CSV.
                </p>
              </Link>
              <Link
                href={`/app/${org.slug}/members`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  Manage Team →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Invite organizers and manage admin roles.
                </p>
              </Link>
              <Link
                href={`/app/${org.slug}/settings`}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 transition-colors hover:bg-[var(--brand-surface)]"
              >
                <p className="text-sm font-bold text-[var(--brand-ink)]">
                  Organization Settings →
                </p>
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  Update brand color, timezone, logo, and donate link.
                </p>
              </Link>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
