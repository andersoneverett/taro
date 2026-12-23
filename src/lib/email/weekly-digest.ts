import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import {
  computeBoundedRetryDelayMs,
  freezeOrLoadQueuePayload,
} from "@/lib/email/payload-freeze";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import {
  escapeHtml,
  resolveBrandColor,
} from "@/lib/email/template-renderer";
import {
  buildDigestUnsubscribeUrl,
  formatShiftWindow,
} from "@/lib/email/templates";
import { getContrastInk } from "@/lib/ui/format";
import type { DebriefIssueTag } from "@/lib/validation/calling";
import {
  computeWinPlanSummary,
  type LiveRateWarning,
  type WinPlanSettingsInput,
  type WinPlanSummary,
} from "@/lib/win-plan";

export const DEFAULT_DIGEST_BATCH_SIZE = 25;
export const MAX_DIGEST_ATTEMPTS = 3;
export const DEFAULT_DIGEST_THROTTLE_MS = 150;
export const DEFAULT_DIGEST_PHASE_BUDGET_MS = 15_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;

interface ClaimedDigestRow {
  id: string;
  org_id: string;
  iso_week: string;
  attempt_count: number;
  claim_expires_at: string;
  rendered_payload: Json | null;
  payload_frozen_at: string | null;
}

export interface DigestStatsPayload {
  aggregates: {
    today_date: string;
    totals: {
      volunteers_attended: number;
      attempts: number;
      contacts: number;
      support_ids: number;
    };
    calibration_totals: {
      attempts: number;
      contacts: number;
      support_ids: number;
      contacts_with_volunteers: number;
      volunteers_with_positive: number;
    };
    rolling_14d: {
      contacts: number;
      support_ids: number;
      volunteers_attended_for_pace: number;
    };
    underfilled_shifts: Array<{
      shift_id: string;
      event_id: string;
      event_title: string;
      starts_at: string;
      ends_at: string;
      capacity: number;
      taken_spots: number;
    }>;
    captain_candidate_count: number;
    captain_candidates: unknown[];
  };
  win_plan_configured: boolean;
  win_plan_settings: {
    election_date: string;
    campaign_start_date: string | null;
    registered_voters: number;
    expected_turnout_pct: number;
    win_threshold_pct: number;
    baseline_support_pct: number;
    target_contact_rate: number;
    target_support_id_rate: number;
    target_contacts_per_shift: number;
    support_id_buffer: number;
  } | null;
  last_7d_field_log: {
    entries_count: number;
    volunteers_attended: number;
    attempts: number;
    contacts: number;
    support_ids: number;
  };
  upcoming_7d: {
    events_count: number;
    shift_count: number;
    confirmed_rsvp_count: number;
  };
  last_7d_debriefs?: {
    debrief_count: number;
    vibe_counts: {
      strong: number;
      steady: number;
      tough: number;
    };
    top_issue_tags: Array<{
      tag: string;
      count: number;
    }>;
  };
  last_7d_volunteer_calls?: {
    attempts: number;
    connected: number;
    rsvps_booked: number;
  };
}

export const ISSUE_TAG_LABELS: Record<DebriefIssueTag, string> = {
  economy_cost_of_living: "Economy & Cost of Living",
  housing: "Housing",
  education_schools: "Education & Schools",
  healthcare: "Healthcare",
  taxes: "Taxes",
  public_safety: "Public Safety",
  transit_infrastructure: "Transit & Infrastructure",
  environment_climate: "Environment & Climate",
  voting_rights: "Voting Rights",
  local_services: "Local Services",
  other: "Other",
};

export interface RenderWeeklyDigestInput {
  orgName: string;
  orgSlug: string;
  timeZone: string;
  brandColor?: string | null;
  isoWeek: string;
  dashboardUrl: string;
  unsubscribeUrl: string;
  stats: DigestStatsPayload;
  winPlanSummary: WinPlanSummary | null;
}

const WARNING_LABELS: Record<LiveRateWarning, string> = {
  zero_contact_rate: "Contact rate hit 0% past 50 attempts (using plan benchmark).",
  zero_support_id_rate: "Support ID rate hit 0% past 25 contacts (using plan benchmark).",
  zero_contacts_per_attendance:
    "Contacts per volunteer attendance hit 0 past 5 attendances (using plan benchmark).",
};

/**
 * Pure Weekly Coordinator Digest renderer (100% HTML-escaped, zero volunteer PII).
 * Surfaces captain_candidate_count as an integer ONLY — never volunteer names or emails.
 */
export function renderWeeklyDigestEmail(input: RenderWeeklyDigestInput): {
  subject: string;
  html: string;
  text: string;
} {
  const { stats, winPlanSummary } = input;
  const agg = stats.aggregates;
  const buttonBg = resolveBrandColor(input.brandColor);
  const buttonFg = getContrastInk(buttonBg);

  const subject = `Weekly Workspace Digest (${input.isoWeek}): ${input.orgName}`
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 160);

  const underfilledLines = agg.underfilled_shifts.map((s) => ({
    title: s.event_title,
    window: formatShiftWindow(s.starts_at, s.ends_at, input.timeZone),
    occupancy: `${s.taken_spots}/${s.capacity}`,
  }));

  const textLines: string[] = [
    `${input.orgName} — Weekly Workspace Digest (${input.isoWeek})`,
    `As of ${agg.today_date} (${input.timeZone})`,
    "",
  ];

  let pacingHtml: string;
  if (stats.win_plan_configured && winPlanSummary) {
    textLines.push("Win Plan Pacing:");
    textLines.push(`  Pace Health: ${winPlanSummary.paceHealth}`);
    textLines.push(
      `  Contacts Progress: ${agg.totals.contacts.toLocaleString()} / ${winPlanSummary.requiredContacts.toLocaleString()} (${winPlanSummary.contactsProgressPct}%)`,
    );
    textLines.push(
      `  Rolling 14d Pace: ${winPlanSummary.rollingContactsPerWeek} contacts/wk, ${winPlanSummary.rollingAttendancesPerWeek} volunteer attendances/wk`,
    );
    if (
      winPlanSummary.requiredAttendancesPerWeek !== null &&
      winPlanSummary.requiredContactsPerWeek !== null
    ) {
      textLines.push(
        `  Required Weekly Pace: ${winPlanSummary.requiredContactsPerWeek.toLocaleString()} contacts/wk, ${winPlanSummary.requiredAttendancesPerWeek} volunteer attendances/wk`,
      );
    } else {
      textLines.push(
        `  Remaining Goal: ${winPlanSummary.contactsRemaining.toLocaleString()} contacts`,
      );
    }
    textLines.push(`  Days to Election: ${winPlanSummary.daysRemaining}`);
    for (const warn of winPlanSummary.liveRateWarnings) {
      textLines.push(`  Note: ${WARNING_LABELS[warn]}`);
    }
    textLines.push("");

    const warningsHtml =
      winPlanSummary.liveRateWarnings.length > 0
        ? `<ul style="margin:8px 0 0;padding-left:18px;color:#78350f;font-size:12px;">${winPlanSummary.liveRateWarnings.map((w) => `<li>${escapeHtml(WARNING_LABELS[w])}</li>`).join("")}</ul>`
        : "";

    pacingHtml = `<h2 style="font-size:15px;margin:20px 0 8px;">Win Plan Pacing</h2>
    <p style="margin:0 0 6px;"><strong>Status:</strong> ${escapeHtml(winPlanSummary.paceHealth)} · <strong>Days remaining:</strong> ${winPlanSummary.daysRemaining}</p>
    <p style="margin:0 0 6px;"><strong>Contacts progress:</strong> ${agg.totals.contacts.toLocaleString()} / ${winPlanSummary.requiredContacts.toLocaleString()} (${winPlanSummary.contactsProgressPct}%)</p>
    <p style="margin:0 0 6px;"><strong>Rolling 14d pace:</strong> ${winPlanSummary.rollingContactsPerWeek} contacts/wk · ${winPlanSummary.rollingAttendancesPerWeek} volunteer attendances/wk</p>
    <p style="margin:0;">${
      winPlanSummary.requiredAttendancesPerWeek !== null &&
      winPlanSummary.requiredContactsPerWeek !== null
        ? `<strong>Required weekly pace:</strong> ${winPlanSummary.requiredContactsPerWeek.toLocaleString()} contacts/wk · ${winPlanSummary.requiredAttendancesPerWeek} volunteer attendances/wk`
        : `<strong>Remaining goal:</strong> ${winPlanSummary.contactsRemaining.toLocaleString()} contacts`
    }</p>${warningsHtml}`;
  } else {
    textLines.push(
      "Win Plan Pacing:",
      "  Set up your Win Plan in the dashboard to unlock live pacing and weekly attendance targets.",
      "",
    );
    pacingHtml = `<h2 style="font-size:15px;margin:20px 0 8px;">Win Plan Pacing</h2>
    <p style="margin:0;color:#5b6375;">Set up your Win Plan in the dashboard to unlock live pacing and weekly volunteer attendance targets.</p>`;
  }

  textLines.push(
    "Last 7 Days Field Log:",
    `  Entries: ${stats.last_7d_field_log.entries_count}`,
    `  Volunteer Attendances: ${stats.last_7d_field_log.volunteers_attended.toLocaleString()}`,
    `  Attempts: ${stats.last_7d_field_log.attempts.toLocaleString()}`,
    `  Contacts: ${stats.last_7d_field_log.contacts.toLocaleString()}`,
    `  Support IDs: ${stats.last_7d_field_log.support_ids.toLocaleString()}`,
    "",
    "Upcoming 7 Days:",
    `  Published Events: ${stats.upcoming_7d.events_count}`,
    `  Active Shifts: ${stats.upcoming_7d.shift_count}`,
    `  Active RSVPs: ${stats.upcoming_7d.confirmed_rsvp_count}`,
    "",
  );

  // Strictly volunteer_recruitment calls ONLY (zero call_time data)
  const volCalls = stats.last_7d_volunteer_calls;
  let volCallsHtml = "";
  if (volCalls) {
    textLines.push(
      "Last 7 Days Volunteer Recruitment Calls:",
      `  Attempts: ${volCalls.attempts.toLocaleString()}`,
      `  Connected: ${volCalls.connected.toLocaleString()}`,
      `  Shifts Booked: ${volCalls.rsvps_booked.toLocaleString()}`,
      "",
    );
    volCallsHtml = `<h2 style="font-size:15px;margin:20px 0 8px;">Last 7 Days Volunteer Recruitment Calls</h2>
    <ul style="margin:0;padding-left:18px;">
      <li>Attempts: ${volCalls.attempts.toLocaleString()}</li>
      <li>Connected: ${volCalls.connected.toLocaleString()}</li>
      <li>Shifts booked: ${volCalls.rsvps_booked.toLocaleString()}</li>
    </ul>`;
  }

  // Provably zero-PII debrief summary (controlled ISSUE_TAG_LABELS only; zero free-text notes)
  const debriefs = stats.last_7d_debriefs;
  let debriefsHtml = "";
  if (debriefs) {
    const safeTags = debriefs.top_issue_tags
      .filter((entry): entry is { tag: DebriefIssueTag; count: number } =>
        Object.prototype.hasOwnProperty.call(ISSUE_TAG_LABELS, entry.tag),
      )
      .slice(0, 5)
      .map((entry) => ({
        label: ISSUE_TAG_LABELS[entry.tag],
        count: entry.count,
      }));

    textLines.push(
      "Last 7 Days Shift Debriefs:",
      `  Debriefs logged: ${debriefs.debrief_count}`,
      `  Turnout vibe: ${debriefs.vibe_counts.strong} strong, ${debriefs.vibe_counts.steady} steady, ${debriefs.vibe_counts.tough} tough`,
    );
    if (safeTags.length > 0) {
      textLines.push("  Top issue themes:");
      for (const t of safeTags) {
        textLines.push(`    - ${t.label}: ${t.count}`);
      }
    }
    textLines.push("");

    const tagsHtml =
      safeTags.length > 0
        ? `<ul style="margin:6px 0 0;padding-left:18px;">${safeTags
            .map(
              (t) =>
                `<li>${escapeHtml(t.label)}: ${t.count}</li>`,
            )
            .join("")}</ul>`
        : "";
    const debriefWord = debriefs.debrief_count === 1 ? "debrief" : "debriefs";
    debriefsHtml = `<h2 style="font-size:15px;margin:20px 0 8px;">Last 7 Days Shift Debriefs</h2>
    <p style="margin:0 0 4px;"><strong>${debriefs.debrief_count}</strong> ${debriefWord} logged · Vibe: ${debriefs.vibe_counts.strong} strong, ${debriefs.vibe_counts.steady} steady, ${debriefs.vibe_counts.tough} tough</p>${tagsHtml}`;
  }

  if (underfilledLines.length > 0) {
    textLines.push("Underfilled Shifts (Next 72h, < 50% capacity):");
    for (const line of underfilledLines) {
      textLines.push(`  - ${line.title} (${line.window}): ${line.occupancy}`);
    }
    textLines.push("");
  }

  const eventWord = stats.upcoming_7d.events_count === 1 ? "event" : "events";
  const shiftWord = stats.upcoming_7d.shift_count === 1 ? "shift" : "shifts";
  const rsvpWord = stats.upcoming_7d.confirmed_rsvp_count === 1 ? "active RSVP" : "active RSVPs";
  const captainWord = agg.captain_candidate_count === 1 ? "supporter" : "supporters";

  textLines.push(
    `Captain Candidates (2+ distinct attended shifts): ${agg.captain_candidate_count}`,
    "  (Individual names are only shown inside your workspace dashboard.)",
    "",
    `Open Dashboard: ${input.dashboardUrl}`,
    "",
    "Note: Win Plan metrics are operational planning estimates based on aggregate activity counts rather than unique-voter totals or election forecasts.",
    `Unsubscribe from Weekly Workspace Digest emails: ${input.unsubscribeUrl}`,
    "Powered by Taro",
  );

  const underfilledHtml =
    underfilledLines.length > 0
      ? `<h2 style="font-size:15px;margin:20px 0 8px;">Underfilled Shifts (Next 72h)</h2>
    <ul style="margin:0;padding-left:18px;">${underfilledLines
      .map(
        (l) =>
          `<li style="margin-bottom:4px;"><strong>${escapeHtml(l.title)}</strong> (${escapeHtml(l.window)}): ${escapeHtml(l.occupancy)}</li>`,
      )
      .join("")}</ul>`
      : "";

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
  </head>
  <body style="margin: 0; padding: 24px 16px; background-color: #F7F5FA; color: #1B1426; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border: 1px solid #D8CCE8; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background-color: ${buttonBg};"></div>
      <div style="padding: 28px;">
        <p style="font-size: 13px; font-weight: 600; color: #544A66; margin: 0 0 6px;">${escapeHtml(input.orgName)} · ${escapeHtml(input.isoWeek)}</p>
        <h1 style="font-size: 22px; color: #1B1426; margin: 0 0 4px;">Weekly Workspace Digest</h1>
        <p style="font-size: 12px; color: #544A66; margin: 0 0 16px;">As of ${escapeHtml(agg.today_date)} (${escapeHtml(input.timeZone)})</p>
        ${pacingHtml}
        <h2 style="font-size:15px;margin:20px 0 8px;">Last 7 Days Field Log</h2>
        <ul style="margin:0;padding-left:18px;">
          <li>Entries logged: ${stats.last_7d_field_log.entries_count}</li>
          <li>Volunteer attendances: ${stats.last_7d_field_log.volunteers_attended.toLocaleString()}</li>
          <li>Attempts: ${stats.last_7d_field_log.attempts.toLocaleString()}</li>
          <li>Contacts: ${stats.last_7d_field_log.contacts.toLocaleString()}</li>
          <li>Support IDs: ${stats.last_7d_field_log.support_ids.toLocaleString()}</li>
        </ul>
        <h2 style="font-size:15px;margin:20px 0 8px;">Upcoming 7 Days</h2>
        <p style="margin:0;">${stats.upcoming_7d.events_count} ${eventWord} · ${stats.upcoming_7d.shift_count} ${shiftWord} · ${stats.upcoming_7d.confirmed_rsvp_count} ${rsvpWord}</p>
        ${volCallsHtml}
        ${debriefsHtml}
        ${underfilledHtml}
        <h2 style="font-size:15px;margin:20px 0 8px;">Future Shift Captains</h2>
        <p style="margin:0;"><strong>${agg.captain_candidate_count}</strong> ${captainWord} with 2+ distinct attended shifts. Individual names are only visible inside your workspace dashboard.</p>
        <p style="margin-top: 24px;"><a href="${escapeHtml(input.dashboardUrl)}" style="display: inline-block; padding: 11px 20px; background: ${buttonBg}; color: ${buttonFg}; text-decoration: none; border-radius: 8px; font-weight: 600;">Open Dashboard</a></p>
        <p style="font-size: 11px; color: #544A66; margin-top: 20px;">Win Plan metrics are operational planning estimates based on aggregate activity counts rather than deduplicated unique-voter totals or election forecasts.</p>
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 20px 0 14px;" />
        <p style="font-size: 12px; color: #544A66; margin: 0 0 6px;">
          You're receiving this weekly summary for ${escapeHtml(input.orgName)}.
          <a href="${escapeHtml(input.unsubscribeUrl)}" style="color: #5B3E8C;">Unsubscribe from Weekly Workspace Digest emails</a>.
        </p>
        <p style="font-size: 11px; color: #544A66; margin: 0;">Powered by Taro</p>
      </div>
    </div>
  </body>
</html>`;

  return {
    subject,
    html,
    text: textLines.join("\n"),
  };
}

export interface ProcessWeeklyDigestsOptions {
  apiKey?: string;
  timeoutMs?: number;
  throttleMs?: number;
  phaseBudgetMs?: number;
  maxRetryDelayMs?: number;
}

export interface ProcessWeeklyDigestsSummary {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  suppressed: number;
  deleted: number;
  deferred: number;
  budgetExceeded: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

function mapRawSettings(
  raw: NonNullable<DigestStatsPayload["win_plan_settings"]>,
): WinPlanSettingsInput {
  return {
    electionDate: raw.election_date,
    campaignStartDate: raw.campaign_start_date,
    registeredVoters: raw.registered_voters,
    expectedTurnoutPct: Number(raw.expected_turnout_pct),
    winThresholdPct: Number(raw.win_threshold_pct),
    baselineSupportPct: Number(raw.baseline_support_pct),
    targetContactRate: Number(raw.target_contact_rate),
    targetSupportIdRate: Number(raw.target_support_id_rate),
    targetContactsPerShift: Number(raw.target_contacts_per_shift),
    supportIdBuffer: Number(raw.support_id_buffer),
  };
}

export async function processDueWeeklyDigests(
  batchSize = DEFAULT_DIGEST_BATCH_SIZE,
  options: ProcessWeeklyDigestsOptions = {},
): Promise<ProcessWeeklyDigestsSummary> {
  const summary: ProcessWeeklyDigestsSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
    deleted: 0,
    deferred: 0,
    budgetExceeded: false,
  };

  const startedAt = Date.now();
  const phaseBudgetMs =
    options.phaseBudgetMs ?? DEFAULT_DIGEST_PHASE_BUDGET_MS;
  const throttleMs = options.throttleMs ?? DEFAULT_DIGEST_THROTTLE_MS;
  const maxRetryDelayMs =
    options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  const admin = createSupabaseAdminClient();
  const env = getServerEnv();

  const { data: claimedRows, error } = await admin.rpc(
    "claim_due_weekly_digests",
    { p_batch_size: batchSize },
  );

  if (error) {
    logger.error("claim_due_weekly_digests RPC failed", { code: error.code });
    throw new Error(
      `claim_due_weekly_digests failed: ${error.code ?? "unknown"}`,
    );
  }
  if (!claimedRows || claimedRows.length === 0) {
    return summary;
  }

  const rows = claimedRows as ClaimedDigestRow[];
  summary.claimed = rows.length;

  const orgIds = [...new Set(rows.map((r) => r.org_id))];
  const [{ data: orgs }, { data: orgSettings }] = await Promise.all([
    admin
      .from("orgs")
      .select("id, name, slug, timezone, brand_color, status")
      .in("id", orgIds),
    admin
      .from("org_private_settings")
      .select(
        "org_id, contact_email, weekly_digest_enabled, digest_unsubscribe_key_version",
      )
      .in("org_id", orgIds),
  ]);

  const contactEmails = [
    ...new Set(
      (orgSettings ?? [])
        .map((s) => s.contact_email.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const { data: suppressions } =
    contactEmails.length > 0
      ? await admin
          .from("email_suppressions")
          .select("email")
          .in("email", contactEmails)
      : { data: [] };

  const orgMap = new Map((orgs ?? []).map((o) => [o.id, o]));
  const opsMap = new Map((orgSettings ?? []).map((s) => [s.org_id, s]));
  const suppressedSet = new Set((suppressions ?? []).map((s) => s.email));
  const fromAddress = getFromAddress(env.APP_BASE_URL);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;

    if (Date.now() - startedAt >= phaseBudgetMs) {
      const remaining = rows.slice(i);
      const nowIso = new Date().toISOString();
      await Promise.all(
        remaining.map((r) =>
          admin
            .from("weekly_digest_sends")
            .update({
              status: "failed",
              attempt_count: Math.max(0, r.attempt_count - 1),
              claim_expires_at: nowIso,
              last_error: "phase_budget_exceeded",
            })
            .eq("id", r.id),
        ),
      );
      summary.deferred += remaining.length;
      summary.budgetExceeded = true;
      break;
    }

    const org = orgMap.get(row.org_id);
    const ops = opsMap.get(row.org_id);

    if (!org || !ops) {
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "failed",
          attempt_count: MAX_DIGEST_ATTEMPTS,
          last_error: "missing_related_record",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const normalizedContact = ops.contact_email.trim().toLowerCase();
    if (!normalizedContact || suppressedSet.has(normalizedContact)) {
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "failed",
          attempt_count: MAX_DIGEST_ATTEMPTS,
          last_error: normalizedContact ? "suppressed" : "missing_contact_email",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.suppressed += 1;
      continue;
    }

    if (
      row.payload_frozen_at === null &&
      (org.status !== "active" || !ops.weekly_digest_enabled)
    ) {
      await admin.from("weekly_digest_sends").delete().eq("id", row.id);
      summary.deleted += 1;
      continue;
    }

    // Only call stats RPC & build HTML when we still need to freeze a fresh payload.
    let preRendered: {
      subject: string;
      html: string;
      text: string;
      unsubscribeUrl: string;
    } | null = null;

    if (row.payload_frozen_at === null) {
      if (!env.tokenSecrets[String(ops.digest_unsubscribe_key_version)]) {
        await admin
          .from("weekly_digest_sends")
          .update({
            status: "failed",
            attempt_count: MAX_DIGEST_ATTEMPTS,
            last_error: "missing_digest_secret_version",
            claim_expires_at: new Date().toISOString(),
          })
          .eq("id", row.id);
        summary.failed += 1;
        continue;
      }

      const { data: rawStats, error: statsError } = await admin.rpc(
        "get_weekly_digest_stats",
        { p_org_id: row.org_id },
      );

      if (statsError || !rawStats) {
        await admin
          .from("weekly_digest_sends")
          .update({
            status: "failed",
            last_error: scrubPiiString(
              statsError?.message ?? "empty_digest_stats",
            ).slice(0, 500),
            claim_expires_at: new Date().toISOString(),
          })
          .eq("id", row.id);
        summary.failed += 1;
        continue;
      }

      const stats = rawStats as unknown as DigestStatsPayload;
      const winPlanSummary =
        stats.win_plan_configured && stats.win_plan_settings
          ? computeWinPlanSummary({
              settings: mapRawSettings(stats.win_plan_settings),
              totals: {
                volunteersAttended: stats.aggregates.totals.volunteers_attended,
                attempts: stats.aggregates.totals.attempts,
                contacts: stats.aggregates.totals.contacts,
                supportIds: stats.aggregates.totals.support_ids,
              },
              calibrationTotals: {
                attempts: stats.aggregates.calibration_totals.attempts,
                contacts: stats.aggregates.calibration_totals.contacts,
                supportIds: stats.aggregates.calibration_totals.support_ids,
                contactsWithVolunteers:
                  stats.aggregates.calibration_totals.contacts_with_volunteers,
                volunteersWithPositive:
                  stats.aggregates.calibration_totals.volunteers_with_positive,
              },
              rolling14d: {
                contacts: stats.aggregates.rolling_14d.contacts,
                supportIds: stats.aggregates.rolling_14d.support_ids,
                volunteersAttendedForPace:
                  stats.aggregates.rolling_14d.volunteers_attended_for_pace,
              },
              todayDate: stats.aggregates.today_date,
            })
          : null;

      const unsubscribeUrl = buildDigestUnsubscribeUrl(
        env.APP_BASE_URL,
        org.id,
        ops.digest_unsubscribe_key_version,
        env.tokenSecrets,
      );
      const dashboardUrl = `${normalizeBaseUrl(env.APP_BASE_URL)}/app/${org.slug}`;

      const rendered = renderWeeklyDigestEmail({
        orgName: org.name,
        orgSlug: org.slug,
        timeZone: org.timezone,
        brandColor: org.brand_color,
        isoWeek: row.iso_week,
        dashboardUrl,
        unsubscribeUrl,
        stats,
        winPlanSummary,
      });

      preRendered = { ...rendered, unsubscribeUrl };
    }

    const freezeResult = await freezeOrLoadQueuePayload({
      admin,
      table: "weekly_digest_sends",
      id: row.id,
      existingPayload: row.rendered_payload,
      existingFrozenAt: row.payload_frozen_at,
      buildPayload: () => ({
        from: fromAddress,
        to: normalizedContact,
        subject: preRendered!.subject,
        html: preRendered!.html,
        text: preRendered!.text,
        reply_to: normalizedContact,
        headers: {
          "List-Unsubscribe": `<${preRendered!.unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      }),
    });

    if (freezeResult.status === "expired") {
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "unknown",
          last_error: "idempotency_window_expired",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      logger.error("Weekly digest exceeded 23h idempotency cutoff", {
        digest_id: row.id,
        org_id: row.org_id,
        iso_week: row.iso_week,
      });
      summary.unknown += 1;
      continue;
    }

    if (freezeResult.status === "error") {
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "failed",
          last_error: scrubPiiString(freezeResult.error).slice(0, 500),
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const sendResult = await sendSingleEmail({
      idempotencyKey: `weekly-digest-${row.id}`,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs,
      email: freezeResult.payload,
    });

    const nowIso = new Date().toISOString();
    if (sendResult.ok) {
      // Always update status = 'sent' BEFORE inserting into notification_log.
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "sent",
          sent_at: nowIso,
          provider_message_id: sendResult.messageId,
          last_error: null,
        })
        .eq("id", row.id);

      await admin.from("notification_log").insert({
        org_id: row.org_id,
        rsvp_id: null,
        channel: "email",
        kind: "weekly_digest",
        provider_message_id: sendResult.messageId,
      });
      summary.sent += 1;
    } else if (sendResult.statusCode === 429) {
      const remainingBudgetMs = Math.max(
        0,
        phaseBudgetMs - (Date.now() - startedAt),
      );
      const delayMs = Math.min(
        computeBoundedRetryDelayMs(
          sendResult.retryAfterSeconds,
          maxRetryDelayMs,
        ),
        remainingBudgetMs,
      );
      if (delayMs > 0) {
        await sleep(delayMs);
      }
      await admin
        .from("weekly_digest_sends")
        .update({
          status: "failed",
          attempt_count: Math.max(0, row.attempt_count - 1),
          last_error: scrubPiiString(sendResult.error).slice(0, 500),
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
    } else {
      const nextStatus: "failed" | "unknown" =
        sendResult.indeterminate && row.attempt_count >= MAX_DIGEST_ATTEMPTS
          ? "unknown"
          : "failed";

      await admin
        .from("weekly_digest_sends")
        .update({
          status: nextStatus,
          last_error: scrubPiiString(sendResult.error).slice(0, 500),
          claim_expires_at: nowIso,
        })
        .eq("id", row.id);

      summary[nextStatus] += 1;
      if (nextStatus === "unknown") {
        logger.error("Weekly digest indeterminate after max attempts", {
          digest_id: row.id,
          org_id: row.org_id,
          iso_week: row.iso_week,
          attempt_count: row.attempt_count,
          status_code: sendResult.statusCode,
        });
      }
    }

    if (
      throttleMs > 0 &&
      i < rows.length - 1 &&
      Date.now() - startedAt < phaseBudgetMs
    ) {
      await sleep(throttleMs);
    }
  }

  return summary;
}
