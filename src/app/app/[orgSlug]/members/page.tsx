import { notFound, redirect } from "next/navigation";
import { OrgMembersManager } from "@/components/org-members-manager";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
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
  if (!membership) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (membership.role !== "admin") {
    redirect(`/app/${org.slug}`);
  }
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/members`));
  }

  const [{ data: members }, { data: capRows }] = await Promise.all([
    admin.rpc("list_org_members", {
      p_org_id: org.id,
    }),
    admin.from("memberships").select("id, can_call_time").eq("org_id", org.id),
  ]);

  const capMap = new Map(
    (capRows ?? []).map((row) => [row.id, Boolean(row.can_call_time)]),
  );
  const initialMembers = (members ?? []).map((member) => ({
    ...member,
    can_call_time: capMap.get(member.membership_id) ?? false,
  }));

  return (
    <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
      <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
        Team &amp; Roles
      </h1>
      <p className="mt-1 text-sm text-[var(--brand-muted)]">
        Invite admins and organizers to <strong>{org.name}</strong>. Enabling
        Call Time / Donor Access on an organizer requires TOTP MFA (
        <code>aal2</code>) for financial actions. The last remaining admin
        cannot be removed or demoted.
      </p>
      <OrgMembersManager
        orgSlug={org.slug}
        isSuspended={org.status !== "active"}
        initialMembers={initialMembers}
      />
    </section>
  );
}
