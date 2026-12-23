import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Field Log",
};
import {
  FieldLogClient,
  type FieldLogEntryItem,
} from "@/components/field-log-client";
import { FieldLogTabs } from "@/components/field-log-tabs";
import {
  ShiftDebriefsPanel,
  type ShiftDebriefItem,
} from "@/components/shift-debriefs-panel";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { loadFieldLogBridgeData } from "@/lib/field-log-bridge";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import type {
  DebriefIssueTag,
  DebriefTurnoutVibe,
} from "@/lib/validation/calling";
import type { FieldLogActivityType } from "@/lib/validation/win-plan";
import { todayInTimeZone } from "@/lib/win-plan";

interface FieldLogPageProps {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<{
    eventId?: string;
    shiftId?: string;
    date?: string;
    volunteers?: string;
    tab?: string;
  }>;
}

const INITIAL_PAGE_SIZE = 50;

export default async function FieldLogPage({
  params,
  searchParams,
}: FieldLogPageProps) {
  const { orgSlug } = await params;
  const sp = searchParams ? await searchParams : {};

  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/field-log`)}`);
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/field-log`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const todayDate = todayInTimeZone(org.timezone);

  const [
    bridge,
    { data: rows, count, error: rowsError },
    { data: debriefRows, count: debriefTotal, error: debriefsError },
  ] = await Promise.all([
    loadFieldLogBridgeData({
      orgId: org.id,
      orgTimezone: org.timezone,
      todayDate,
      rawEventId: sp.eventId,
      rawShiftId: sp.shiftId,
      rawDate: sp.date,
      rawVolunteers: sp.volunteers,
    }),
    admin
      .from("field_log")
      .select(
        "id, org_id, logged_by, event_id, shift_id, activity_date, activity_type, volunteers_attended, attempts, contacts, support_ids, notes, idempotency_key, created_at, updated_at",
        { count: "exact" },
      )
      .eq("org_id", org.id)
      .order("activity_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(0, INITIAL_PAGE_SIZE - 1),
    admin
      .from("shift_debriefs")
      .select(
        "id, author_user_id, field_log_id, event_id, shift_id, debrief_date, ward_precinct, turnout_vibe, issue_tags, issue_notes, turf_blockers, standout_volunteers, general_notes, created_at, updated_at",
        { count: "exact" },
      )
      .eq("org_id", org.id)
      .order("debrief_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50),
  ]);

  if (rowsError || debriefsError) {
    const err = rowsError ?? debriefsError;
    logger.error("Failed to load field log", {
      route: "/app/[orgSlug]/field-log",
      org_id: org.id,
      pg_code: err?.code ?? "unknown",
      message: err?.message ?? "unknown",
    });
    return <QueryErrorState title="Couldn't load field log" />;
  }

  const eventTitleMap = new Map(bridge.orgEvents.map((e) => [e.id, e.title]));
  const shiftStartMap = new Map(
    bridge.orgShifts.map((s) => [s.id, s.starts_at]),
  );

  // Fetch any linked event/shift metadata not already in the top selector caps.
  const missingEventIds = [
    ...new Set(
      (rows ?? [])
        .map((r) => r.event_id)
        .filter((id): id is string => Boolean(id) && !eventTitleMap.has(id!)),
    ),
  ];
  const missingShiftIds = [
    ...new Set(
      (rows ?? [])
        .map((r) => r.shift_id)
        .filter((id): id is string => Boolean(id) && !shiftStartMap.has(id!)),
    ),
  ];

  if (missingEventIds.length > 0 || missingShiftIds.length > 0) {
    const [{ data: extraEvents }, { data: extraShifts }] = await Promise.all([
      missingEventIds.length > 0
        ? admin
            .from("events")
            .select("id, title")
            .eq("org_id", org.id)
            .in("id", missingEventIds)
        : Promise.resolve({ data: [] as Array<{ id: string; title: string }> }),
      missingShiftIds.length > 0
        ? admin
            .from("shifts")
            .select("id, starts_at")
            .eq("org_id", org.id)
            .in("id", missingShiftIds)
        : Promise.resolve({
            data: [] as Array<{ id: string; starts_at: string }>,
          }),
    ]);
    for (const ev of extraEvents ?? []) eventTitleMap.set(ev.id, ev.title);
    for (const s of extraShifts ?? []) shiftStartMap.set(s.id, s.starts_at);
  }

  const initialEntries: FieldLogEntryItem[] = (rows ?? []).map((row) => ({
    ...row,
    activity_type: row.activity_type as FieldLogActivityType,
    event_title: row.event_id ? (eventTitleMap.get(row.event_id) ?? null) : null,
    shift_starts_at: row.shift_id
      ? (shiftStartMap.get(row.shift_id) ?? null)
      : null,
  }));

  // Count entries per shift for the loaded page so dropdown selection warns quickly.
  const loggedShiftCounts: Record<string, number> = {};
  for (const row of initialEntries) {
    if (row.shift_id) {
      loggedShiftCounts[row.shift_id] =
        (loggedShiftCounts[row.shift_id] ?? 0) + 1;
    }
  }
  if (bridge.prefill.shiftId && bridge.existingShiftEntryCount > 0) {
    loggedShiftCounts[bridge.prefill.shiftId] = Math.max(
      loggedShiftCounts[bridge.prefill.shiftId] ?? 0,
      bridge.existingShiftEntryCount,
    );
  }

  const initialDebriefs: ShiftDebriefItem[] = (debriefRows ?? []).map((row) => ({
    ...row,
    turnout_vibe: row.turnout_vibe as DebriefTurnoutVibe,
    issue_tags: (row.issue_tags ?? []) as DebriefIssueTag[],
  }));

  const initialTab = sp.tab === "debriefs" ? "debriefs" : "log";
  const entryTotal = count ?? initialEntries.length;
  const resolvedDebriefTotal = debriefTotal ?? initialDebriefs.length;

  return (
    <FieldLogTabs
      initialTab={initialTab}
      entryCount={entryTotal}
      debriefCount={resolvedDebriefTotal}
      fieldLogContent={
        <FieldLogClient
          orgSlug={org.slug}
          orgTimezone={org.timezone}
          isSuspended={org.status !== "active"}
          role={effectiveRole}
          currentUserId={auth.userId}
          todayDate={todayDate}
          orgEvents={bridge.orgEvents}
          orgShifts={bridge.orgShifts}
          prefill={bridge.prefill}
          initialExistingShiftEntryCount={bridge.existingShiftEntryCount}
          initialExistingShiftLatestDate={bridge.existingShiftLatestDate}
          initialEntries={initialEntries}
          initialTotal={entryTotal}
          pageSize={INITIAL_PAGE_SIZE}
          loggedShiftCounts={loggedShiftCounts}
        />
      }
      debriefsContent={
        <ShiftDebriefsPanel
          orgSlug={org.slug}
          isSuspended={org.status !== "active"}
          role={effectiveRole}
          currentUserId={auth.userId}
          todayDate={todayDate}
          events={bridge.orgEvents}
          shifts={bridge.orgShifts}
          initialDebriefs={initialDebriefs}
          initialTotal={resolvedDebriefTotal}
        />
      }
    />
  );
}
