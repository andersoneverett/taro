import { describe, expect, it } from "vitest";
import {
  buildDefaultWinPlanSettings,
  ceilSafe,
  computeTurnoutScenarios,
  computeWinPlanSummary,
  round6,
  todayInTimeZone,
} from "@/lib/win-plan";
import {
  fieldLogCreateSchema,
  fieldLogListQuerySchema,
  winPlanSettingsSchema,
} from "@/lib/validation/win-plan";

const EMPTY_TOTALS = {
  volunteersAttended: 0,
  attempts: 0,
  contacts: 0,
  supportIds: 0,
};

const EMPTY_CAL = {
  attempts: 0,
  contacts: 0,
  supportIds: 0,
  contactsWithVolunteers: 0,
  volunteersWithPositive: 0,
};

const EMPTY_ROLLING = {
  contacts: 0,
  supportIds: 0,
  volunteersAttendedForPace: 0,
};

describe("Stage A2 Win Plan calculation engine & Zod validation", () => {
  it("guards floating-point rounding with ceilSafe(100 * 1.1) === 110", () => {
    expect(round6(100 * 1.1)).toBe(110);
    expect(ceilSafe(100 * 1.1)).toBe(110);
  });

  it("computes default Win Plan math accurately", () => {
    const today = "2026-12-22";
    const settings = buildDefaultWinPlanSettings(today); // 50k voters, 30% turnout, 52% win, 42% base
    const summary = computeWinPlanSummary({
      settings,
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });

    expect(summary.expectedBallots).toBe(15000);
    expect(summary.winNumber).toBe(7800);
    expect(summary.estimatedBaseVotes).toBe(6300);
    expect(summary.voteGap).toBe(1500);
    expect(summary.requiredSupportIds).toBe(1725); // ceil(1500 * 1.15)
    expect(summary.requiredContacts).toBe(4929); // ceil(1725 / 0.35)
    expect(summary.requiredAttempts).toBe(22405); // ceil(4929 / 0.22)
    expect(summary.daysRemaining).toBe(120);
    expect(summary.weeksRemainingForTarget).toBe(17.1);
    expect(summary.calibration.contactRate.source).toBe("plan");
    expect(summary.calibration.supportIdRate.source).toBe("plan");
    expect(summary.calibration.contactsPerAttendance.source).toBe("plan");
    expect(summary.liveRateWarnings).toEqual([]);
    expect(summary.paceHealth).toBe("No Recent Activity");
  });

  it("calibrates each rate independently and falls back cleanly on 0% live rates", () => {
    const today = "2026-12-22";
    const settings = buildDefaultWinPlanSettings(today);

    // Contact rate live (50+ attempts, >0), support ID rate hits 0% fallback (25+ contacts, 0 IDs),
    // contacts/attendance stays on plan (<5 attendances).
    const summary = computeWinPlanSummary({
      settings,
      totals: { volunteersAttended: 4, attempts: 100, contacts: 30, supportIds: 0 },
      calibrationTotals: {
        attempts: 100,
        contacts: 30,
        supportIds: 0,
        contactsWithVolunteers: 30,
        volunteersWithPositive: 4,
      },
      rolling14d: { contacts: 30, supportIds: 0, volunteersAttendedForPace: 4 },
      todayDate: today,
    });

    expect(summary.calibration.contactRate.source).toBe("live");
    expect(summary.effectiveContactRate).toBe(0.3);
    expect(summary.calibration.supportIdRate.source).toBe("plan_zero_fallback");
    expect(summary.effectiveSupportIdRate).toBe(settings.targetSupportIdRate);
    expect(summary.calibration.contactsPerAttendance.source).toBe("plan");
    expect(summary.effectiveContactsPerAttendance).toBe(settings.targetContactsPerShift);
    expect(summary.liveRateWarnings).toEqual(["zero_support_id_rate"]);
    expect(summary.paceHealth).not.toBe("No Target");

    // All three hit 0% fallback simultaneously
    const allZero = computeWinPlanSummary({
      settings,
      totals: { volunteersAttended: 5, attempts: 60, contacts: 0, supportIds: 0 },
      calibrationTotals: {
        attempts: 60,
        contacts: 0,
        supportIds: 0,
        contactsWithVolunteers: 0,
        volunteersWithPositive: 5,
      },
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(allZero.calibration.contactRate.source).toBe("plan_zero_fallback");
    expect(allZero.calibration.contactsPerAttendance.source).toBe("plan_zero_fallback");
    expect(allZero.liveRateWarnings).toEqual([
      "zero_contact_rate",
      "zero_contacts_per_attendance",
    ]);
  });

  it("handles Election Day (null weekly targets), past, 1d, 7d, 8d boundaries, and all 8 Pace Health states", () => {
    const today = "2026-12-22";
    const base = buildDefaultWinPlanSettings(today);

    // 1. Election Ended
    const ended = computeWinPlanSummary({
      settings: { ...base, electionDate: "2026-12-21" },
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(ended.paceHealth).toBe("Election Ended");
    expect(ended.daysRemaining).toBe(0);
    expect(ended.requiredContactsPerWeek).toBeNull();
    expect(ended.requiredAttendancesPerWeek).toBeNull();

    // 2. No Target (baseline >= win threshold)
    const noTarget = computeWinPlanSummary({
      settings: { ...base, baselineSupportPct: 0.6 },
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(noTarget.requiredContacts).toBe(0);
    expect(noTarget.paceHealth).toBe("No Target");

    // 3. Goal Reached
    const reached = computeWinPlanSummary({
      settings: { ...base, electionDate: today },
      totals: { volunteersAttended: 300, attempts: 25000, contacts: 5000, supportIds: 1800 },
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(reached.paceHealth).toBe("Goal Reached");

    // 4. Election Day (unreached) -> null weekly targets, exact remaining goal
    const eday = computeWinPlanSummary({
      settings: { ...base, electionDate: today },
      totals: { volunteersAttended: 100, attempts: 5000, contacts: 1000, supportIds: 350 },
      calibrationTotals: EMPTY_CAL,
      rolling14d: { contacts: 200, supportIds: 70, volunteersAttendedForPace: 10 },
      todayDate: today,
    });
    expect(eday.paceHealth).toBe("Election Day");
    expect(eday.daysRemaining).toBe(0);
    expect(eday.exactWeeksRemaining).toBe(0);
    expect(eday.atCurrentPaceContacts).toBe(1000);
    expect(eday.requiredContactsPerWeek).toBeNull();
    expect(eday.requiredAttendancesPerWeek).toBeNull();
    expect(eday.weeklyAttendanceGap).toBeNull();

    // Boundaries: 1d, 7d, 8d
    const d1 = computeWinPlanSummary({
      settings: { ...base, electionDate: "2026-12-23" },
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(d1.weeksRemainingForTarget).toBe(1);

    const d7 = computeWinPlanSummary({
      settings: { ...base, electionDate: "2026-12-29" },
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(d7.weeksRemainingForTarget).toBe(1);

    const d8 = computeWinPlanSummary({
      settings: { ...base, electionDate: "2026-12-30" },
      totals: EMPTY_TOTALS,
      calibrationTotals: EMPTY_CAL,
      rolling14d: EMPTY_ROLLING,
      todayDate: today,
    });
    expect(d8.weeksRemainingForTarget).toBe(1.1);

    // 5. On Track / Watch / Behind Pace
    // 10 weeks out (70 days), requiredContacts = 4929 -> 95% = 4682.55, 75% = 3696.75
    const s70 = { ...base, electionDate: "2027-03-02" };
    const onTrack = computeWinPlanSummary({
      settings: s70,
      totals: { volunteersAttended: 0, attempts: 0, contacts: 1000, supportIds: 0 },
      calibrationTotals: EMPTY_CAL,
      rolling14d: { contacts: 800, supportIds: 0, volunteersAttendedForPace: 20 }, // 400/wk * 10 = 4000 -> 5000
      todayDate: today,
    });
    expect(onTrack.paceHealth).toBe("On Track");
    expect(onTrack.rollingAttendancesPerWeek).toBe(10);

    const watch = computeWinPlanSummary({
      settings: s70,
      totals: { volunteersAttended: 0, attempts: 0, contacts: 1000, supportIds: 0 },
      calibrationTotals: EMPTY_CAL,
      rolling14d: { contacts: 600, supportIds: 0, volunteersAttendedForPace: 15 }, // 300/wk * 10 = 3000 -> 4000
      todayDate: today,
    });
    expect(watch.paceHealth).toBe("Watch");

    const behind = computeWinPlanSummary({
      settings: s70,
      totals: { volunteersAttended: 0, attempts: 0, contacts: 500, supportIds: 0 },
      calibrationTotals: EMPTY_CAL,
      rolling14d: { contacts: 200, supportIds: 0, volunteersAttendedForPace: 5 }, // 100/wk * 10 = 1000 -> 1500
      todayDate: today,
    });
    expect(behind.paceHealth).toBe("Behind Pace");
  });

  it("produces monotonic Low/Base/High turnout scenarios including < 0.05 and > 0.95", () => {
    const today = "2026-12-22";
    const base = buildDefaultWinPlanSettings(today);

    for (const expectedTurnoutPct of [0.03, 0.3, 0.97]) {
      const scenarios = computeTurnoutScenarios({
        settings: { ...base, expectedTurnoutPct },
        effectiveSupportIdRate: base.targetSupportIdRate,
      });
      expect(scenarios.map((s) => s.label)).toEqual(["Low", "Base", "High"]);
      expect(scenarios[0]!.turnoutPct).toBeLessThanOrEqual(scenarios[1]!.turnoutPct);
      expect(scenarios[1]!.turnoutPct).toBeLessThanOrEqual(scenarios[2]!.turnoutPct);
      expect(scenarios[0]!.expectedBallots).toBeLessThanOrEqual(scenarios[1]!.expectedBallots);
      expect(scenarios[1]!.expectedBallots).toBeLessThanOrEqual(scenarios[2]!.expectedBallots);
    }
  });

  it("validates Win Plan and Field Log Zod schemas strictly", () => {
    // Reject impossible calendar date
    expect(
      winPlanSettingsSchema.safeParse({
        ...buildDefaultWinPlanSettings("2026-12-22"),
        electionDate: "2026-02-30",
      }).success,
    ).toBe(false);

    // Reject campaignStartDate > electionDate
    expect(
      winPlanSettingsSchema.safeParse({
        ...buildDefaultWinPlanSettings("2026-12-22"),
        electionDate: "2027-01-10",
        campaignStartDate: "2027-01-11",
      }).success,
    ).toBe(false);

    // Reject contacts > attempts, supportIds > contacts, count > 1_000_000, shiftId without eventId
    expect(
      fieldLogCreateSchema.safeParse({
        activityDate: "2026-12-20",
        activityType: "canvass",
        volunteersAttended: 1,
        attempts: 5,
        contacts: 6,
        supportIds: 0,
        idempotencyKey: "k1",
      }).success,
    ).toBe(false);

    expect(
      fieldLogCreateSchema.safeParse({
        activityDate: "2026-12-20",
        activityType: "canvass",
        volunteersAttended: 1,
        attempts: 10,
        contacts: 4,
        supportIds: 5,
        idempotencyKey: "k2",
      }).success,
    ).toBe(false);

    expect(
      fieldLogCreateSchema.safeParse({
        activityDate: "2026-12-20",
        activityType: "canvass",
        volunteersAttended: 1_000_001,
        attempts: 10,
        contacts: 4,
        supportIds: 1,
        idempotencyKey: "k3",
      }).success,
    ).toBe(false);

    expect(
      fieldLogCreateSchema.safeParse({
        activityDate: "2026-12-20",
        activityType: "canvass",
        volunteersAttended: 1,
        attempts: 10,
        contacts: 4,
        supportIds: 1,
        shiftId: "11111111-1111-4111-8111-111111111111",
        idempotencyKey: "k4",
      }).success,
    ).toBe(false);

    // Reject inverted filter range
    expect(
      fieldLogListQuerySchema.safeParse({ from: "2026-12-20", to: "2026-12-10" })
        .success,
    ).toBe(false);

    // Timezone date formatting helper returns YYYY-MM-DD
    expect(todayInTimeZone("America/New_York", new Date("2026-12-22T02:00:00Z"))).toBe(
      "2026-12-21",
    );
  });
});
