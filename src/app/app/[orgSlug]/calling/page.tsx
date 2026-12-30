import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Calling",
};
import {
  CallingHubClient,
  type HubEventOption,
  type HubQueueCounts,
  type HubScriptItem,
  type HubSegmentOption,
  type HubSessionItem,
} from "@/components/calling-hub-client";
import { QueryErrorState } from "@/components/query-error-state";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import type { CallMode, CallScriptStatus, CallSessionStatus } from "@/lib/validation/calling";

interface CallingHubPageProps {
  params: Promise<{ orgSlug: string }>;
}

function emptyQueueCounts(): HubQueueCounts {
  return {
    pending: 0,
    leased: 0,
    completed: 0,
    skipped: 0,
    dnc_suppressed: 0,
    total: 0,
  };
}

export default async function CallingHubPage({ params }: CallingHubPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/calling`)}`);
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/calling`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canWrite =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";
  const canArchiveScript = effectiveRole === "admin" && org.status === "active";
  const canAccessFinancials = canAccessOrgFinancials(auth, org.id);
  const needsFinancialMfaStepUp = Boolean(
    membership?.role === "organizer" &&
      membership.canCallTime &&
      auth.aal !== "aal2",
  );
  const canSeeCallTimeTab = canAccessFinancials || needsFinancialMfaStepUp;
  const mfaStepUpHref = mfaRedirectPath(auth, `/app/${org.slug}/calling`);

  let scriptsQuery = admin
    .from("call_scripts")
    .select(
      "id, script_type, title, status, current_version_number, updated_at",
    )
    .eq("org_id", org.id)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });
  if (!canAccessFinancials) {
    scriptsQuery = scriptsQuery.neq("script_type", "call_time");
  }

  let sessionsQuery = admin
    .from("call_sessions")
    .select(
      "id, session_type, title, script_id, source_segment_id, target_event_id, status, max_attempts, created_by, created_at, closed_at",
    )
    .eq("org_id", org.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (!canAccessFinancials) {
    sessionsQuery = sessionsQuery.neq("session_type", "call_time");
  }

  let segmentsQuery = admin
    .from("saved_segments")
    .select("id, name, requires_financial_access")
    .eq("org_id", org.id)
    .order("name", { ascending: true });
  if (!canAccessFinancials) {
    segmentsQuery = segmentsQuery.eq("requires_financial_access", false);
  }

  const [scriptsRes, sessionsRes, segmentsRes, segmentCountsRes, eventsRes] =
    await Promise.all([
      scriptsQuery,
      sessionsQuery,
      segmentsQuery,
      admin.rpc("list_saved_segments_with_counts", {
        p_org_id: org.id,
        p_actor_user_id: auth.userId,
        p_actor_aal: auth.aal ?? "aal1",
      }),
      admin
        .from("events")
        .select("id, title")
        .eq("org_id", org.id)
        .eq("status", "published")
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

  const hubErr =
    scriptsRes.error ?? sessionsRes.error ?? segmentsRes.error ?? eventsRes.error;
  if (hubErr) {
    logger.error("Failed to load calling hub", {
      route: "/app/[orgSlug]/calling",
      org_id: org.id,
      pg_code: hubErr.code ?? "unknown",
      message: hubErr.message,
    });
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">Calling</h1>
        <QueryErrorState title="Couldn't load calling sessions and scripts" />
      </div>
    );
  }

  const rawScripts = scriptsRes.data ?? [];
  const rawSessions = sessionsRes.data ?? [];

  const [versionsRes, queueRes] = await Promise.all([
    rawScripts.length > 0
      ? admin
          .from("call_script_versions")
          .select("id, script_id, version_number, body, created_at")
          .eq("org_id", org.id)
          .in(
            "script_id",
            rawScripts.map((s) => s.id),
          )
      : Promise.resolve({ data: [], error: null }),
    rawSessions.length > 0
      ? admin
          .from("call_queue_items")
          .select("session_id, status")
          .eq("org_id", org.id)
          .in(
            "session_id",
            rawSessions.map((s) => s.id),
          )
      : Promise.resolve({ data: [], error: null }),
  ]);

  const targetVerByScript = new Map(
    rawScripts.map((s) => [s.id, s.current_version_number]),
  );
  const currentBodyByScript = new Map<string, string>();
  for (const v of versionsRes.data ?? []) {
    if (v.version_number === targetVerByScript.get(v.script_id)) {
      currentBodyByScript.set(v.script_id, v.body);
    }
  }

  const countsBySession = new Map<string, HubQueueCounts>();
  for (const row of queueRes.data ?? []) {
    const bucket = countsBySession.get(row.session_id) ?? emptyQueueCounts();
    bucket.total += 1;
    switch (row.status) {
      case "pending":
        bucket.pending += 1;
        break;
      case "leased":
        bucket.leased += 1;
        break;
      case "completed":
        bucket.completed += 1;
        break;
      case "skipped":
        bucket.skipped += 1;
        break;
      case "dnc_suppressed":
        bucket.dnc_suppressed += 1;
        break;
    }
    countsBySession.set(row.session_id, bucket);
  }

  const initialScripts: HubScriptItem[] = rawScripts.map((s) => ({
    id: s.id,
    script_type: s.script_type as CallMode,
    title: s.title,
    status: s.status as CallScriptStatus,
    current_version_number: s.current_version_number,
    current_body: currentBodyByScript.get(s.id) ?? "",
    updated_at: s.updated_at,
  }));

  const initialSessions: HubSessionItem[] = rawSessions.map((s) => ({
    id: s.id,
    session_type: s.session_type as CallMode,
    title: s.title,
    script_id: s.script_id,
    source_segment_id: s.source_segment_id,
    target_event_id: s.target_event_id,
    status: s.status as CallSessionStatus,
    max_attempts: s.max_attempts,
    created_by: s.created_by,
    created_at: s.created_at,
    closed_at: s.closed_at,
    queue: countsBySession.get(s.id) ?? emptyQueueCounts(),
  }));

  const totalBySegmentId = new Map<string, number>();
  for (const row of segmentCountsRes.data ?? []) {
    totalBySegmentId.set(row.id, Number(row.match_count ?? 0));
  }

  const rawSegments = segmentsRes.data ?? [];
  const callableCounts = await Promise.all(
    rawSegments.map(async (seg) => {
      const totalPeople = totalBySegmentId.get(seg.id) ?? 0;
      if (totalPeople === 0) return [seg.id, 0] as const;

      let callableWithPhone = 0;
      const pageSize = 100;
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages && page <= 10) {
        const { data: rows, error: listErr } = await admin.rpc(
          "list_org_supporters",
          {
            p_org_id: org.id,
            p_actor_user_id: auth.userId,
            p_actor_aal: auth.aal ?? "aal1",
            p_segment_id: seg.id,
            p_include_dnc: false,
            p_page: page,
            p_page_size: pageSize,
          },
        );
        if (listErr) break;
        const batch = rows ?? [];
        if (batch.length === 0) break;
        totalPages = Math.ceil(Number(batch[0]?.total_count ?? 0) / pageSize);
        for (const r of batch) {
          if (
            r.is_contactable_phone &&
            !r.do_not_call &&
            !r.do_not_contact &&
            !r.bad_phone
          ) {
            callableWithPhone += 1;
          }
        }
        page += 1;
      }
      return [seg.id, callableWithPhone] as const;
    }),
  );
  const callableBySegmentId = new Map<string, number>(callableCounts);

  const segments: HubSegmentOption[] = rawSegments.map((seg) => ({
    id: seg.id,
    name: seg.name,
    requires_financial_access: seg.requires_financial_access,
    total_people: totalBySegmentId.get(seg.id) ?? 0,
    callable_with_phone: callableBySegmentId.get(seg.id) ?? 0,
  }));

  const events: HubEventOption[] = (eventsRes.data ?? []).map((ev) => ({
    id: ev.id,
    title: ev.title,
  }));

  return (
    <CallingHubClient
      orgSlug={org.slug}
      isSuspended={org.status !== "active"}
      isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
      isAdmin={effectiveRole === "admin"}
      currentUserId={auth.userId}
      canWrite={canWrite}
      canArchiveScript={canArchiveScript}
      canAccessFinancials={canAccessFinancials}
      canSeeCallTimeTab={canSeeCallTimeTab}
      needsFinancialMfaStepUp={needsFinancialMfaStepUp}
      mfaStepUpHref={mfaStepUpHref}
      initialScripts={initialScripts}
      initialSessions={initialSessions}
      segments={segments}
      events={events}
    />
  );
}
