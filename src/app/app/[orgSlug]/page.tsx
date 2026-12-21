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
    .select("id, name, slug, timezone, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  if (!membership) {
    redirect("/app");
  }

  return (
    <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
      <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
        Workspace Overview
      </p>
      <h1 className="mt-2 text-3xl font-bold text-[var(--brand-ink)]">
        {org.name}
      </h1>
      <p className="mt-2 text-sm text-[var(--brand-muted)]">
        URL-scoped workspace for <code>/{org.slug}</code> · Timezone:{" "}
        {org.timezone} · Role: <strong>{membership.role}</strong> · Status:{" "}
        <strong>{org.status}</strong>
      </p>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link
          href={`/app/${org.slug}/events`}
          className="rounded-lg bg-[var(--brand-primary)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
        >
          Manage Events &amp; Shifts
        </Link>
        {membership.role === "admin" ? (
          <>
            <Link
              href={`/app/${org.slug}/settings`}
              className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--brand-ink)]"
            >
              Organization Settings
            </Link>
            <Link
              href={`/app/${org.slug}/members`}
              className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--brand-ink)]"
            >
              Manage Team
            </Link>
          </>
        ) : null}
      </div>
    </section>
  );
}
