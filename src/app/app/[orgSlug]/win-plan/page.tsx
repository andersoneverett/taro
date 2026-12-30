import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Win Plan",
};
import { SettingsSubnav } from "@/components/settings-subnav";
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
    <div className="space-y-6">
      <SettingsSubnav
        orgSlug={org.slug}
        active="win-plan"
        canManageSettings={
          effectiveRole === "admin" || effectiveRole === "platform_admin"
        }
      />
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

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--brand-ink)]">
              Field Log &amp; Shift Debriefs
            </h2>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              Track door knocks, call attempts, and organizer notes alongside
              your Win Plan. These records connect to Batch B Voter Outreach.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/app/${org.slug}/field-log`}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Open Field Log
            </Link>
            <Link
              href={`/app/${org.slug}/field-log?tab=debriefs`}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Shift Debriefs
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
