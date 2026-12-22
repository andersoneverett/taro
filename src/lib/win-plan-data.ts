import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  buildDefaultWinPlanSettings,
  computeTurnoutScenarios,
  computeWinPlanSummary,
  type TurnoutScenario,
  type WinPlanCalibrationTotals,
  type WinPlanRolling14d,
  type WinPlanSettingsInput,
  type WinPlanSummary,
  type WinPlanTotals,
} from "@/lib/win-plan";

export interface UnderfilledShiftItem {
  shift_id: string;
  event_id: string;
  event_title: string;
  starts_at: string;
  ends_at: string;
  capacity: number;
  taken_spots: number;
}

export interface CaptainCandidateItem {
  person_id: string;
  first_name: string;
  last_name: string;
  attended_shift_count: number;
}

export interface WinPlanDashboardData {
  settings: WinPlanSettingsInput;
  isDefault: boolean;
  todayDate: string;
  totals: WinPlanTotals;
  calibrationTotals: WinPlanCalibrationTotals;
  rolling14d: WinPlanRolling14d;
  summary: WinPlanSummary;
  scenarios: TurnoutScenario[];
  underfilledShifts: UnderfilledShiftItem[];
  captainCandidateCount: number;
  captainCandidates: CaptainCandidateItem[];
}

interface RawAggregatesPayload {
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
  underfilled_shifts: UnderfilledShiftItem[];
  captain_candidate_count: number;
  captain_candidates: CaptainCandidateItem[];
}

/**
 * Loads SQL-aggregated Win Plan metrics and settings for an organization.
 * NEVER inserts or modifies win_plan_settings on read.
 */
export async function loadWinPlanDashboardData(
  orgId: string,
  actorUserId: string,
): Promise<WinPlanDashboardData> {
  const admin = createSupabaseAdminClient();

  const [{ data: rawAgg, error: aggError }, { data: settingsRow, error: settingsError }] =
    await Promise.all([
      admin.rpc("get_win_plan_aggregates", {
        p_org_id: orgId,
        p_actor_user_id: actorUserId,
      }),
      admin
        .from("win_plan_settings")
        .select(
          "election_date, campaign_start_date, registered_voters, expected_turnout_pct, win_threshold_pct, baseline_support_pct, target_contact_rate, target_support_id_rate, target_contacts_per_shift, support_id_buffer",
        )
        .eq("org_id", orgId)
        .maybeSingle(),
    ]);

  if (aggError || !rawAgg) {
    throw new Error(
      `Failed to load win plan aggregates: ${aggError?.message ?? "empty result"}`,
    );
  }
  if (settingsError) {
    throw new Error(`Failed to load win plan settings: ${settingsError.message}`);
  }

  const agg = rawAgg as unknown as RawAggregatesPayload;
  const todayDate = agg.today_date;
  const isDefault = !settingsRow;

  const settings: WinPlanSettingsInput = settingsRow
    ? {
        electionDate: settingsRow.election_date,
        campaignStartDate: settingsRow.campaign_start_date,
        registeredVoters: settingsRow.registered_voters,
        expectedTurnoutPct: Number(settingsRow.expected_turnout_pct),
        winThresholdPct: Number(settingsRow.win_threshold_pct),
        baselineSupportPct: Number(settingsRow.baseline_support_pct),
        targetContactRate: Number(settingsRow.target_contact_rate),
        targetSupportIdRate: Number(settingsRow.target_support_id_rate),
        targetContactsPerShift: Number(settingsRow.target_contacts_per_shift),
        supportIdBuffer: Number(settingsRow.support_id_buffer),
      }
    : buildDefaultWinPlanSettings(todayDate);

  const totals: WinPlanTotals = {
    volunteersAttended: agg.totals.volunteers_attended,
    attempts: agg.totals.attempts,
    contacts: agg.totals.contacts,
    supportIds: agg.totals.support_ids,
  };

  const calibrationTotals: WinPlanCalibrationTotals = {
    attempts: agg.calibration_totals.attempts,
    contacts: agg.calibration_totals.contacts,
    supportIds: agg.calibration_totals.support_ids,
    contactsWithVolunteers: agg.calibration_totals.contacts_with_volunteers,
    volunteersWithPositive: agg.calibration_totals.volunteers_with_positive,
  };

  const rolling14d: WinPlanRolling14d = {
    contacts: agg.rolling_14d.contacts,
    supportIds: agg.rolling_14d.support_ids,
    volunteersAttendedForPace: agg.rolling_14d.volunteers_attended_for_pace,
  };

  const summary = computeWinPlanSummary({
    settings,
    totals,
    calibrationTotals,
    rolling14d,
    todayDate,
  });

  const scenarios = computeTurnoutScenarios({
    settings,
    effectiveSupportIdRate: summary.effectiveSupportIdRate,
  });

  return {
    settings,
    isDefault,
    todayDate,
    totals,
    calibrationTotals,
    rolling14d,
    summary,
    scenarios,
    underfilledShifts: agg.underfilled_shifts ?? [],
    captainCandidateCount: agg.captain_candidate_count ?? 0,
    captainCandidates: agg.captain_candidates ?? [],
  };
}
