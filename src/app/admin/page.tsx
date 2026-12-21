import { redirect } from "next/navigation";
import { AdminConsole, type AdminOrgItem } from "@/components/admin-console";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export default async function AdminPage() {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    redirect("/login?next=/admin");
  }
  if (!auth.isPlatformAdmin) {
    redirect("/app");
  }
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, "/admin"));
  }

  const admin = createSupabaseAdminClient();
  const { data: orgRows } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at, is_demo, created_at, org_private_settings(contact_email)",
    )
    .order("created_at", { ascending: false });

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

  return (
    <main className="mx-auto min-h-screen max-w-5xl px-6 py-10">
      <AdminConsole initialOrgs={initialOrgs} operatorEmail={auth.email} />
    </main>
  );
}
