import { notFound, redirect } from "next/navigation";
import { OrgShellNav } from "@/components/org-shell-nav";
import { TaroMascotHelper } from "@/components/taro-pizzazz";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgLayoutProps {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgDashboardLayout({
  children,
  params,
}: OrgLayoutProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, name, slug, brand_color, logo_url, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const personAccount = auth.personAccounts.find((pa) => pa.org.id === org.id);
  if (!membership && !auth.isPlatformAdmin && !personAccount) {
    redirect("/app");
  }

  // Admin role and platform_admin require aal2 MFA everywhere in the org dashboard.
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}`));
  }

  const displayRole: "admin" | "organizer" | "platform_admin" | "supporter" =
    membership
      ? membership.role
      : auth.isPlatformAdmin
        ? "platform_admin"
        : "supporter";

  const supporterWorkspaces =
    displayRole === "supporter"
      ? auth.personAccounts
          .filter((pa) => pa.org.status === "active")
          .map((pa) => ({ slug: pa.org.slug, name: pa.org.name }))
      : [];

  const isSidebarLayout = displayRole !== "supporter";

  let dueFollowUpsCount = 0;
  if (isSidebarLayout) {
    const nowIso = new Date().toISOString();
    const [peopleDueRes, actDueRes] = await Promise.all([
      admin
        .from("people")
        .select("id")
        .eq("org_id", org.id)
        .lte("next_follow_up_at", nowIso)
        .limit(200),
      admin
        .from("supporter_activities")
        .select("person_id")
        .eq("org_id", org.id)
        .eq("status", "planned")
        .not("due_at", "is", null)
        .lte("due_at", nowIso)
        .limit(200),
    ]);
    const dueIds = new Set<string>();
    for (const r of peopleDueRes.data ?? []) dueIds.add(r.id);
    for (const r of actDueRes.data ?? []) dueIds.add(r.person_id);
    dueFollowUpsCount = dueIds.size;
  }

  return (
    <div className="min-h-screen bg-[var(--brand-canvas)]">
      <OrgShellNav
        orgSlug={org.slug}
        orgName={org.name}
        brandColor={org.brand_color}
        logoUrl={org.logo_url}
        role={displayRole}
        supporterWorkspaces={supporterWorkspaces}
        dueFollowUpsCount={dueFollowUpsCount}
      />

      <div className={isSidebarLayout ? "lg:pl-[220px]" : ""}>
        {displayRole === "platform_admin" ? (
          <div
            role="status"
            className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-2.5 text-center text-sm font-medium text-[var(--brand-ink)]"
          >
            Viewing in read-only Platform Admin mode. Join this workspace as a
            member to make changes.
          </div>
        ) : null}

        {org.status !== "active" && displayRole !== "supporter" ? (
          <div
            role="alert"
            className="border-b border-amber-300 bg-amber-50 px-6 py-3 text-center text-sm font-medium text-amber-950"
          >
            {org.status === "paused"
              ? "This workspace is currently paused and read-only. Queued emails are canceled and public signups are disabled until an admin resumes the workspace."
              : org.status === "deleted"
                ? "This workspace is scheduled for deletion and is read-only. Contact support if you need help."
                : "This workspace is currently suspended and read-only. Changes to events, shifts, check-ins, Win Plan, field logs, debriefs, calling sessions and scripts, supporters, email settings and templates, workspace settings, and team memberships are disabled (admins may still export data)."}
          </div>
        ) : null}

        <main className="mx-auto max-w-5xl px-4 py-7 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>
      {isSidebarLayout ? <TaroMascotHelper orgSlug={org.slug} /> : null}
    </div>
  );
}
