/**
 * Pure Win Plan calculation engine (zero DB or React imports).
 * Governing spec: docs/batch-a-win-plan-field-log-spec.md (v1.4) Section 5.
 */

export const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
export const ceilSafe = (n: number): number => Math.ceil(round6(n));
export const roundSafe = (n: number): number => Math.round(round6(n));
export const roundTo = (n: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(round6(n * factor)) / factor;
};

export type CalibrationSource = "live" | "plan" | "plan_zero_fallback";

export type LiveRateWarning =
  | "zero_contact_rate"
  | "zero_support_id_rate"
  | "zero_contacts_per_attendance";

export type PaceHealthStatus =
  | "Election Ended"
  | "No Target"
  | "Goal Reached"
  | "Election Day"
  | "No Recent Activity"
  | "On Track"
  | "Watch"
  | "Behind Pace";

export interface WinPlanSettingsInput {
  electionDate: string; // YYYY-MM-DD
  campaignStartDate: string | null; // YYYY-MM-DD | null
  registeredVoters: number;
  expectedTurnoutPct: number; // (0, 1]
  winThresholdPct: number; // (0, 1]
  baselineSupportPct: number; // [0, 1]
  targetContactRate: number; // (0, 1]
  targetSupportIdRate: number; // (0, 1]
  targetContactsPerShift: number; // > 0
  supportIdBuffer: number; // [1, 3]
}

export interface WinPlanTotals {
  volunteersAttended: number;
  attempts: number;
  contacts: number;
  supportIds: number;
}

export interface WinPlanCalibrationTotals {
  attempts: number;
  contacts: number;
  supportIds: number;
  contactsWithVolunteers: number;
  volunteersWithPositive: number;
}

export interface WinPlanRolling14d {
  contacts: number;
  supportIds: number;
  volunteersAttendedForPace: number;
}

export interface RateCalibrationDetail {
  value: number;
  source: CalibrationSource;
  sampleCurrent: number;
  sampleThreshold: number;
}

export interface WinPlanSummary {
  expectedBallots: number;
  winNumber: number;
  estimatedBaseVotes: number;
  voteGap: number;
  requiredSupportIds: number;
  requiredContacts: number;
  requiredAttempts: number;
  effectiveContactRate: number;
  effectiveSupportIdRate: number;
  effectiveContactsPerAttendance: number;
  calibration: {
    contactRate: RateCalibrationDetail;
    supportIdRate: RateCalibrationDetail;
    contactsPerAttendance: RateCalibrationDetail;
  };
  liveRateWarnings: LiveRateWarning[];
  daysRemaining: number;
  exactWeeksRemaining: number;
  weeksRemainingForTarget: number;
  rollingContactsPerWeek: number;
  rollingSupportPerWeek: number;
  rollingAttendancesPerWeek: number;
  atCurrentPaceContacts: number;
  atCurrentPaceSupportIds: number;
  requiredContactsPerWeek: number | null;
  requiredAttendancesPerWeek: number | null;
  weeklyAttendanceGap: number | null;
  contactsRemaining: number;
  supportIdsRemaining: number;
  contactsProgressPct: number;
  paceHealth: PaceHealthStatus;
}

export interface TurnoutScenario {
  label: "Low" | "Base" | "High";
  turnoutPct: number;
  expectedBallots: number;
  winNumber: number;
  voteGap: number;
  requiredContacts: number;
}

export const CALIBRATION_THRESHOLDS = {
  contactRateAttempts: 50,
  supportIdRateContacts: 25,
  contactsPerAttendanceVolunteers: 5,
} as const;

export function parseIsoCalendarDateUtc(isoDate: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match || !match[1] || !match[2] || !match[3]) {
    throw new Error(`Invalid ISO calendar date: ${isoDate}`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ISO calendar date: ${isoDate}`);
  }
  return date;
}

export function calendarDaysBetween(fromDate: string, toDate: string): number {
  const fromUtc = parseIsoCalendarDateUtc(fromDate).getTime();
  const toUtc = parseIsoCalendarDateUtc(toDate).getTime();
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

export function addCalendarDays(isoDate: string, days: number): string {
  const base = parseIsoCalendarDateUtc(isoDate);
  base.setUTCDate(base.getUTCDate() + days);
  const y = String(base.getUTCFullYear()).padStart(4, "0");
  const m = String(base.getUTCMonth() + 1).padStart(2, "0");
  const d = String(base.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;
  if (!y || !m || !d) {
    return now.toISOString().slice(0, 10);
  }
  return `${y}-${m}-${d}`;
}

export function buildDefaultWinPlanSettings(
  todayDate: string,
): WinPlanSettingsInput {
  return {
    electionDate: addCalendarDays(todayDate, 120),
    campaignStartDate: null,
    registeredVoters: 50000,
    expectedTurnoutPct: 0.3,
    winThresholdPct: 0.52,
    baselineSupportPct: 0.42,
    targetContactRate: 0.22,
    targetSupportIdRate: 0.35,
    targetContactsPerShift: 20,
    supportIdBuffer: 1.15,
  };
}

export function computeWinPlanSummary(params: {
  settings: WinPlanSettingsInput;
  totals: WinPlanTotals;
  calibrationTotals: WinPlanCalibrationTotals;
  rolling14d: WinPlanRolling14d;
  todayDate: string;
}): WinPlanSummary {
  const { settings, totals, calibrationTotals, rolling14d, todayDate } = params;
  const liveRateWarnings: LiveRateWarning[] = [];

  // Per-rate calibration (excludes activity_type = 'other', filtered by campaignStartDate).
  let contactRate: RateCalibrationDetail;
  if (calibrationTotals.attempts >= CALIBRATION_THRESHOLDS.contactRateAttempts) {
    const live = calibrationTotals.contacts / calibrationTotals.attempts;
    if (live === 0) {
      liveRateWarnings.push("zero_contact_rate");
      contactRate = {
        value: settings.targetContactRate,
        source: "plan_zero_fallback",
        sampleCurrent: calibrationTotals.attempts,
        sampleThreshold: CALIBRATION_THRESHOLDS.contactRateAttempts,
      };
    } else {
      contactRate = {
        value: live,
        source: "live",
        sampleCurrent: calibrationTotals.attempts,
        sampleThreshold: CALIBRATION_THRESHOLDS.contactRateAttempts,
      };
    }
  } else {
    contactRate = {
      value: settings.targetContactRate,
      source: "plan",
      sampleCurrent: calibrationTotals.attempts,
      sampleThreshold: CALIBRATION_THRESHOLDS.contactRateAttempts,
    };
  }

  let supportIdRate: RateCalibrationDetail;
  if (calibrationTotals.contacts >= CALIBRATION_THRESHOLDS.supportIdRateContacts) {
    const live = calibrationTotals.supportIds / calibrationTotals.contacts;
    if (live === 0) {
      liveRateWarnings.push("zero_support_id_rate");
      supportIdRate = {
        value: settings.targetSupportIdRate,
        source: "plan_zero_fallback",
        sampleCurrent: calibrationTotals.contacts,
        sampleThreshold: CALIBRATION_THRESHOLDS.supportIdRateContacts,
      };
    } else {
      supportIdRate = {
        value: live,
        source: "live",
        sampleCurrent: calibrationTotals.contacts,
        sampleThreshold: CALIBRATION_THRESHOLDS.supportIdRateContacts,
      };
    }
  } else {
    supportIdRate = {
      value: settings.targetSupportIdRate,
      source: "plan",
      sampleCurrent: calibrationTotals.contacts,
      sampleThreshold: CALIBRATION_THRESHOLDS.supportIdRateContacts,
    };
  }

  let contactsPerAttendance: RateCalibrationDetail;
  if (
    calibrationTotals.volunteersWithPositive >=
    CALIBRATION_THRESHOLDS.contactsPerAttendanceVolunteers
  ) {
    const live =
      calibrationTotals.contactsWithVolunteers /
      calibrationTotals.volunteersWithPositive;
    if (live === 0) {
      liveRateWarnings.push("zero_contacts_per_attendance");
      contactsPerAttendance = {
        value: settings.targetContactsPerShift,
        source: "plan_zero_fallback",
        sampleCurrent: calibrationTotals.volunteersWithPositive,
        sampleThreshold: CALIBRATION_THRESHOLDS.contactsPerAttendanceVolunteers,
      };
    } else {
      contactsPerAttendance = {
        value: live,
        source: "live",
        sampleCurrent: calibrationTotals.volunteersWithPositive,
        sampleThreshold: CALIBRATION_THRESHOLDS.contactsPerAttendanceVolunteers,
      };
    }
  } else {
    contactsPerAttendance = {
      value: settings.targetContactsPerShift,
      source: "plan",
      sampleCurrent: calibrationTotals.volunteersWithPositive,
      sampleThreshold: CALIBRATION_THRESHOLDS.contactsPerAttendanceVolunteers,
    };
  }

  const effectiveContactRate = contactRate.value;
  const effectiveSupportIdRate = supportIdRate.value;
  const effectiveContactsPerAttendance = contactsPerAttendance.value;

  const expectedBallots = roundSafe(
    settings.registeredVoters * settings.expectedTurnoutPct,
  );
  const winNumber = ceilSafe(expectedBallots * settings.winThresholdPct);
  const estimatedBaseVotes = roundSafe(
    expectedBallots * settings.baselineSupportPct,
  );
  const voteGap = Math.max(0, winNumber - estimatedBaseVotes);

  const requiredSupportIds = ceilSafe(voteGap * settings.supportIdBuffer);
  const requiredContacts = ceilSafe(requiredSupportIds / effectiveSupportIdRate);
  const requiredAttempts = ceilSafe(requiredContacts / effectiveContactRate);

  const rawDaysDelta = calendarDaysBetween(todayDate, settings.electionDate);
  const daysRemaining = Math.max(0, rawDaysDelta);
  const exactWeeksRemaining = daysRemaining / 7;
  const weeksRemainingForTarget =
    daysRemaining > 0 ? Math.max(1, roundTo(exactWeeksRemaining, 1)) : 0;

  // Rolling 14-day pace (inclusive [todayDate - 13, todayDate]).
  const rollingContactsPerWeek = roundTo(rolling14d.contacts / 2, 1);
  const rollingSupportPerWeek = roundTo(rolling14d.supportIds / 2, 1);
  const rollingAttendancesPerWeek = roundTo(
    rolling14d.volunteersAttendedForPace / 2,
    1,
  );

  const atCurrentPaceContacts = roundSafe(
    totals.contacts + rollingContactsPerWeek * exactWeeksRemaining,
  );
  const atCurrentPaceSupportIds = roundSafe(
    totals.supportIds + rollingSupportPerWeek * exactWeeksRemaining,
  );

  const contactsRemaining = Math.max(0, requiredContacts - totals.contacts);
  const supportIdsRemaining = Math.max(0, requiredSupportIds - totals.supportIds);

  const requiredContactsPerWeek =
    daysRemaining > 0
      ? ceilSafe(contactsRemaining / weeksRemainingForTarget)
      : null;
  const requiredAttendancesPerWeek =
    requiredContactsPerWeek !== null
      ? ceilSafe(requiredContactsPerWeek / effectiveContactsPerAttendance)
      : null;
  const weeklyAttendanceGap =
    requiredAttendancesPerWeek !== null
      ? Math.max(0, roundTo(requiredAttendancesPerWeek - rollingAttendancesPerWeek, 1))
      : null;

  const contactsProgressPct =
    requiredContacts > 0
      ? Math.min(100, roundTo((totals.contacts / requiredContacts) * 100, 1))
      : 100;

  // Pace Health Status (strict Section 5.6 evaluation order).
  let paceHealth: PaceHealthStatus;
  if (settings.electionDate < todayDate) {
    paceHealth = "Election Ended";
  } else if (requiredContacts === 0) {
    paceHealth = "No Target";
  } else if (totals.contacts >= requiredContacts) {
    paceHealth = "Goal Reached";
  } else if (settings.electionDate === todayDate) {
    paceHealth = "Election Day";
  } else if (rollingContactsPerWeek === 0) {
    paceHealth = "No Recent Activity";
  } else if (atCurrentPaceContacts >= requiredContacts * 0.95) {
    paceHealth = "On Track";
  } else if (atCurrentPaceContacts >= requiredContacts * 0.75) {
    paceHealth = "Watch";
  } else {
    paceHealth = "Behind Pace";
  }

  return {
    expectedBallots,
    winNumber,
    estimatedBaseVotes,
    voteGap,
    requiredSupportIds,
    requiredContacts,
    requiredAttempts,
    effectiveContactRate,
    effectiveSupportIdRate,
    effectiveContactsPerAttendance,
    calibration: {
      contactRate,
      supportIdRate,
      contactsPerAttendance,
    },
    liveRateWarnings,
    daysRemaining,
    exactWeeksRemaining,
    weeksRemainingForTarget,
    rollingContactsPerWeek,
    rollingSupportPerWeek,
    rollingAttendancesPerWeek,
    atCurrentPaceContacts,
    atCurrentPaceSupportIds,
    requiredContactsPerWeek,
    requiredAttendancesPerWeek,
    weeklyAttendanceGap,
    contactsRemaining,
    supportIdsRemaining,
    contactsProgressPct,
    paceHealth,
  };
}

export function computeTurnoutScenarios(params: {
  settings: WinPlanSettingsInput;
  effectiveSupportIdRate: number;
}): TurnoutScenario[] {
  const { settings, effectiveSupportIdRate } = params;
  const base = settings.expectedTurnoutPct;
  const lowTurnoutPct = round6(Math.min(base, Math.max(0.05, base - 0.05)));
  const highTurnoutPct = round6(Math.max(base, Math.min(0.95, base + 0.05)));

  const items: Array<{ label: "Low" | "Base" | "High"; turnoutPct: number }> = [
    { label: "Low", turnoutPct: lowTurnoutPct },
    { label: "Base", turnoutPct: base },
    { label: "High", turnoutPct: highTurnoutPct },
  ];

  return items.map(({ label, turnoutPct }) => {
    const expectedBallots = roundSafe(settings.registeredVoters * turnoutPct);
    const winNumber = ceilSafe(expectedBallots * settings.winThresholdPct);
    const estimatedBaseVotes = roundSafe(
      expectedBallots * settings.baselineSupportPct,
    );
    const voteGap = Math.max(0, winNumber - estimatedBaseVotes);
    const requiredSupportIds = ceilSafe(voteGap * settings.supportIdBuffer);
    const requiredContacts = ceilSafe(
      requiredSupportIds / effectiveSupportIdRate,
    );
    return {
      label,
      turnoutPct,
      expectedBallots,
      winNumber,
      voteGap,
      requiredContacts,
    };
  });
}
