import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Team",
};
import { OrgMembersManager } from "@/components/org-members-manager";
import { QueryErrorState } from "@/components/query-error-state";
import { SettingsSubnav } from "@/components/settings-subnav";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { listEnrichedOrgMembers } from "@/lib/members";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgMembersPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgMembersPage({ params }: OrgMembersPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, name, slug, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (membership && membership.role !== "admin") {
    redirect(`/app/${org.slug}`);
  }
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/members`));
  }
  const isReadOnlyPlatformAdmin = !membership && auth.isPlatformAdmin;

  const { members: initialMembers, error: membersError } = await listEnrichedOrgMembers(org.id);

  return (
    <div className="space-y-6">
      <SettingsSubnav orgSlug={org.slug} active="team" canManageSettings />
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
          Team &amp; Roles
        </h1>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          Invite admins and organizers to <strong>{org.name}</strong>. Enabling
          Call Time / Donor Access on an organizer requires an authenticator app
          (2FA) for financial actions. The last remaining admin cannot be removed
          or demoted.
        </p>
        {membersError ? (
          <div className="mt-6">
            <QueryErrorState
              title="Couldn't load team members"
              description={membersError}
            />
          </div>
        ) : (
          <OrgMembersManager
            orgSlug={org.slug}
            currentUserId={auth.userId}
            isSuspended={org.status !== "active"}
            isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
            initialMembers={initialMembers}
          />
        )}
      </section>
    </div>
  );
}
