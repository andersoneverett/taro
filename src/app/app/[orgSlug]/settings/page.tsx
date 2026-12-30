import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Workspace Settings",
};
import { OrgSettingsForm } from "@/components/org-settings-form";
import { WorkspaceOperationsCard } from "@/components/workspace-operations-card";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgSettingsPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgSettingsPage({
  params,
}: OrgSettingsPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, has_sample_data, purge_after, org_private_settings(contact_email, mailing_address, paid_for_by)",
    )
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/settings`));
  }
  const isReadOnlyPlatformAdmin = !membership && auth.isPlatformAdmin;

  const settings = Array.isArray(org.org_private_settings)
    ? org.org_private_settings[0]
    : org.org_private_settings;

  const normalizedStatus: "active" | "paused" | "suspended" | "deleted" =
    org.status === "paused" ||
    org.status === "suspended" ||
    org.status === "deleted"
      ? org.status
      : "active";

  return (
    <div className="space-y-6">
      <nav
        aria-label="Settings sections"
        className="flex items-center gap-2 border-b border-[var(--brand-border)] pb-3"
      >
        <Link
          href={`/app/${org.slug}/settings`}
          aria-current="page"
          className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm"
        >
          General
        </Link>
        <Link
          href={`/app/${org.slug}/settings/emails`}
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Emails
        </Link>
      </nav>

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
              Workspace Settings
            </h1>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              Update branding, time zone, and private contact email for{" "}
              <strong>{org.name}</strong>.
            </p>
          </div>
          {org.status === "active" ? (
            <Link
              href={`/${org.slug}`}
              target="_blank"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Preview Public Page ↗
            </Link>
          ) : null}
        </div>
        <OrgSettingsForm
          orgSlug={org.slug}
          isSuspended={org.status !== "active"}
          isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
          initial={{
            name: org.name,
            brand_color: org.brand_color,
            timezone: org.timezone,
            contact_email: settings?.contact_email ?? "",
            logo_url: org.logo_url,
            external_donate_url: org.external_donate_url,
            paid_for_by: settings?.paid_for_by ?? null,
            mailing_address: settings?.mailing_address ?? null,
          }}
        />
      </section>

      <WorkspaceOperationsCard
        orgSlug={org.slug}
        orgStatus={normalizedStatus}
        hasSampleData={Boolean(org.has_sample_data)}
        purgeAfter={org.purge_after ?? null}
        isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
      />
    </div>
  );
}
