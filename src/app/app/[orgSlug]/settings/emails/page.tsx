import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Email Settings",
};
import { OrgEmailSettingsClient } from "@/components/org-email-settings-client";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  loadMergedOrgEmailTemplates,
  loadOrgEmailSettings,
} from "@/lib/email/email-settings-data";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgEmailSettingsPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgEmailSettingsPage({
  params,
}: OrgEmailSettingsPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(
      `/login?next=${encodeURIComponent(`/app/${orgSlug}/settings/emails`)}`,
    );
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
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/settings/emails`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canEdit = effectiveRole === "admin" && org.status === "active";

  const [templates, emailSettings] = await Promise.all([
    loadMergedOrgEmailTemplates(org.id),
    loadOrgEmailSettings({ id: org.id, timezone: org.timezone }),
  ]);

  return (
    <div className="space-y-4">
      {effectiveRole === "admin" || effectiveRole === "platform_admin" ? (
        <nav
          aria-label="Settings sections"
          className="flex items-center gap-2 border-b border-[var(--brand-border)] pb-3"
        >
          <Link
            href={`/app/${org.slug}/settings`}
            className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            General
          </Link>
          <Link
            href={`/app/${org.slug}/settings/emails`}
            aria-current="page"
            className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm"
          >
            Emails
          </Link>
        </nav>
      ) : null}

      <OrgEmailSettingsClient
        orgSlug={org.slug}
        orgName={org.name}
        orgTimezone={org.timezone}
        isSuspended={org.status !== "active"}
        role={effectiveRole}
        canEdit={canEdit}
        initialTemplates={templates}
        initialSettings={emailSettings}
      />
    </div>
  );
}
