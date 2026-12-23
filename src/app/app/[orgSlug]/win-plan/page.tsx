import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Win Plan",
};
import { WinPlanClient } from "@/components/win-plan-client";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { loadWinPlanDashboardData } from "@/lib/win-plan-data";

interface WinPlanPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function WinPlanPage({ params }: WinPlanPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/win-plan`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, timezone, status")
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/win-plan`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canEdit = effectiveRole === "admin" && org.status === "active";

  const wp = await loadWinPlanDashboardData(org.id, auth.userId);

  return (
    <WinPlanClient
      orgSlug={org.slug}
      orgTimezone={org.timezone}
      isSuspended={org.status !== "active"}
      canEdit={canEdit}
      initialIsDefault={wp.isDefault}
      initialTodayDate={wp.todayDate}
      initialSettings={wp.settings}
      initialTotals={wp.totals}
      initialCalibrationTotals={wp.calibrationTotals}
      initialRolling14d={wp.rolling14d}
    />
  );
}
