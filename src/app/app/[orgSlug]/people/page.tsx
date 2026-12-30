import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "People",
};
import {
  OrgPeopleManager,
  type SavedSegmentItem,
  type SupporterDirectoryRow,
  type SupporterSummaryStats,
  type SupporterTagItem,
} from "@/components/org-people-manager";
import { QueryErrorState } from "@/components/query-error-state";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import { loadOrgStaffOwners } from "@/lib/crm/supporter-data";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgPeoplePageProps {
  params: Promise<{ orgSlug: string }>;
}

const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_LAPSED_DAYS = 30;

export default async function OrgPeoplePage({ params }: OrgPeoplePageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/people`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some(
    (pa) => pa.org.id === org.id,
  );
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/people`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canWrite =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";
  const canDelete = effectiveRole === "admin" && org.status === "active";
  const canExportCsv = effectiveRole === "admin";
  const canExportPeopleCsv =
    effectiveRole === "admin" || effectiveRole === "organizer";
  const canAccessFinancials = canAccessOrgFinancials(auth, org.id);
  const needsFinancialMfaStepUp = Boolean(
    membership?.role === "organizer" &&
      membership.canCallTime &&
      auth.aal !== "aal2",
  );
  const mfaStepUpHref = mfaRedirectPath(auth, `/app/${org.slug}/people`);

  const actorAal = auth.aal ?? "aal1";
  const [summaryRes, listRes, segmentsRes, tagsRes, staffOwners] =
    await Promise.all([
      admin.rpc("get_org_supporter_summary", {
        p_org_id: org.id,
        p_actor_user_id: auth.userId,
        p_actor_aal: actorAal,
        p_lapsed_days: DEFAULT_LAPSED_DAYS,
      }),
      admin.rpc("list_org_supporters", {
        p_org_id: org.id,
        p_actor_user_id: auth.userId,
        p_actor_aal: actorAal,
        p_type: "all",
        p_lapsed_days: DEFAULT_LAPSED_DAYS,
        p_page: 1,
        p_page_size: DEFAULT_PAGE_SIZE,
      }),
      admin.rpc("list_saved_segments_with_counts", {
        p_org_id: org.id,
        p_actor_user_id: auth.userId,
        p_actor_aal: actorAal,
      }),
      admin
        .from("supporter_tags")
        .select("id, name, slug, color")
        .eq("org_id", org.id)
        .order("name", { ascending: true }),
      loadOrgStaffOwners(org.id),
    ]);

  const queryErr =
    summaryRes.error ?? listRes.error ?? segmentsRes.error ?? tagsRes.error;
  if (queryErr) {
    logger.error("Failed to load supporters directory", {
      route: "/app/[orgSlug]/people",
      org_id: org.id,
      pg_code: queryErr.code ?? "unknown",
      message: queryErr.message,
    });
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">People</h1>
        <QueryErrorState title="Couldn't load supporters" />
      </div>
    );
  }

  const initialSummary: SupporterSummaryStats = summaryRes.data?.[0] ?? {
    total_supporters: 0,
    volunteers: 0,
    attended_volunteers: 0,
    yard_sign_hosts: 0,
    house_party_hosts: 0,
    endorsements: 0,
    pledged_donors: canAccessFinancials ? 0 : null,
    fulfilled_donors: canAccessFinancials ? 0 : null,
    pledged_total_cents: canAccessFinancials ? 0 : null,
    fulfilled_total_cents: canAccessFinancials ? 0 : null,
    portal_activated: 0,
    lapsed_count: 0,
    lapsed_days: DEFAULT_LAPSED_DAYS,
  };

  const rows = listRes.data ?? [];
  const totalCount = Number(rows[0]?.total_count ?? 0);
  const initialPeople: SupporterDirectoryRow[] = rows.map(
    ({ total_count: _tc, ...rest }) => {
      void _tc;
      return rest;
    },
  );

  const initialSegments: SavedSegmentItem[] = (segmentsRes.data ?? []).map(
    (seg) => ({
      id: seg.id,
      name: seg.name,
      description: seg.description,
      filter_spec:
        seg.filter_spec &&
        typeof seg.filter_spec === "object" &&
        !Array.isArray(seg.filter_spec)
          ? (seg.filter_spec as Record<string, unknown>)
          : {},
      requires_financial_access: seg.requires_financial_access,
      match_count: seg.match_count,
    }),
  );

  const initialTags: SupporterTagItem[] = (tagsRes.data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    color: t.color,
  }));

  return (
    <div className="space-y-4">
      <nav
        aria-label="People sections"
        className="flex flex-wrap items-center gap-2 border-b border-[var(--brand-border)] pb-3"
      >
        <Link
          href={`/app/${org.slug}/people`}
          aria-current="page"
          className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm"
        >
          Directory
        </Link>
        <Link
          href={`/app/${org.slug}/people/import`}
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Import People
        </Link>
        {effectiveRole === "admin" ? (
          <Link
            href={`/app/${org.slug}/people/duplicates`}
            className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Duplicates
          </Link>
        ) : null}
      </nav>
      <OrgPeopleManager
      orgSlug={org.slug}
      isSuspended={org.status !== "active"}
      isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
      canWrite={canWrite}
      canDelete={canDelete}
      canExportCsv={canExportCsv}
      canExportPeopleCsv={canExportPeopleCsv}
      canAccessFinancials={canAccessFinancials}
      needsFinancialMfaStepUp={needsFinancialMfaStepUp}
      mfaStepUpHref={mfaStepUpHref}
      initialSummary={initialSummary}
      initialPeople={initialPeople}
      initialPagination={{
        page: 1,
        page_size: DEFAULT_PAGE_SIZE,
        total_count: totalCount,
        total_pages:
          totalCount === 0 ? 0 : Math.ceil(totalCount / DEFAULT_PAGE_SIZE),
      }}
      initialSegments={initialSegments}
      initialTags={initialTags}
      staffOwners={staffOwners}
    />
    </div>
  );
}
