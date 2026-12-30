import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Operator Console",
};
import { AdminConsole, type AdminOrgItem } from "@/components/admin-console";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { isEmailSenderConfigured } from "@/lib/email/resend";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export default async function AdminPage() {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  // Stealth /admin: unauthenticated and non-platform-admin callers get identical 404.
  if (!auth || !auth.isPlatformAdmin) {
    notFound();
  }
  // Verified platform_admin at aal1 steps up cleanly via /mfa/verify.
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, "/admin"));
  }

  const admin = createSupabaseAdminClient();
  const { data: orgRows, error: orgsError } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at, is_demo, created_at, org_private_settings(contact_email)",
    )
    .order("created_at", { ascending: false });

  if (orgsError) {
    logger.error("Failed to load organizations in admin console", {
      route: "/admin",
      pg_code: orgsError.code ?? "unknown",
      message: orgsError.message,
    });
    return (
      <main className="mx-auto min-h-screen max-w-5xl space-y-6 px-6 py-10">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
          Operator Console
        </h1>
        <QueryErrorState title="Couldn't load organizations" />
      </main>
    );
  }

  const initialOrgs: AdminOrgItem[] = await Promise.all(
    (orgRows ?? []).map(async (org) => {
      const { data: admins } = await admin.rpc("list_org_admin_accessibility", {
        p_org_id: org.id,
      });
      const settings = Array.isArray(org.org_private_settings)
        ? org.org_private_settings[0]
        : org.org_private_settings;
      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        brand_color: org.brand_color,
        timezone: org.timezone,
        status: org.status as "active" | "suspended",
        is_demo: org.is_demo,
        contact_email: settings?.contact_email ?? "",
        admins: admins ?? [],
      };
    }),
  );

  const emailSenderConfigured = isEmailSenderConfigured();

  return (
    <main className="mx-auto min-h-screen max-w-5xl px-6 py-10">
      {!emailSenderConfigured ? (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-900 shadow-sm"
        >
          <p className="font-bold">Email sender address is not configured</p>
          <p className="mt-1">
            Set <code className="font-mono text-xs">EMAIL_FROM_ADDRESS</code> to
            a verified sender address. Outgoing RSVP confirmations, reminders,
            and digests will fail until it is configured.
          </p>
        </div>
      ) : null}
      <AdminConsole initialOrgs={initialOrgs} operatorEmail={auth.email} />
    </main>
  );
}
