"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useUnsavedChangesWarning } from "@/hooks/use-unsaved-changes-warning";
import {
  computeTurnoutScenarios,
  computeWinPlanSummary,
  type CalibrationSource,
  type LiveRateWarning,
  type PaceHealthStatus,
  type RateCalibrationDetail,
  type WinPlanCalibrationTotals,
  type WinPlanRolling14d,
  type WinPlanSettingsInput,
  type WinPlanTotals,
} from "@/lib/win-plan";

interface WinPlanClientProps {
  orgSlug: string;
  orgTimezone: string;
  isSuspended: boolean;
  canEdit: boolean;
  initialIsDefault: boolean;
  initialTodayDate: string;
  initialSettings: WinPlanSettingsInput;
  initialTotals: WinPlanTotals;
  initialCalibrationTotals: WinPlanCalibrationTotals;
  initialRolling14d: WinPlanRolling14d;
}

const PACE_BADGE_CLASSES: Record<PaceHealthStatus, string> = {
  "On Track": "border-emerald-300 bg-emerald-50 text-emerald-900",
  "Goal Reached": "border-emerald-300 bg-emerald-100 text-emerald-950",
  Watch: "border-amber-300 bg-amber-50 text-amber-950",
  "Behind Pace": "border-red-300 bg-red-50 text-red-900",
  "No Recent Activity": "border-neutral-300 bg-neutral-100 text-neutral-800",
  "Election Day": "border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
  "Election Ended": "border-neutral-300 bg-neutral-100 text-neutral-700",
  "No Target": "border-neutral-300 bg-neutral-100 text-neutral-700",
};

const CALIBRATION_BADGE: Record<
  CalibrationSource,
  { label: string; className: string }
> = {
  live: {
    label: "Live Field Log",
    className: "border-emerald-300 bg-emerald-50 text-emerald-900",
  },
  plan: {
    label: "Plan Benchmark",
    className:
      "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-primary)]",
  },
  plan_zero_fallback: {
    label: "Fallback: 0% Live",
    className: "border-amber-300 bg-amber-100 text-amber-950",
  },
};

const WARNING_MESSAGES: Record<LiveRateWarning, string> = {
  zero_contact_rate:
    "Contact rate hit 0% after 50+ attempts. Using your benchmark target contact rate until positive contacts are logged.",
  zero_support_id_rate:
    "Support ID rate hit 0% after 25+ contacts. Using your benchmark target support ID rate until support IDs are logged.",
  zero_contacts_per_attendance:
    "Contacts per volunteer attendance hit 0 after 5+ volunteer attendances. Using your benchmark target until contacts are logged.",
};

function formatPct(decimal: number, digits = 1): string {
  return `${(decimal * 100).toFixed(digits)}%`;
}

function toPctInput(decimal: number): string {
  return String(Number((decimal * 100).toFixed(2)));
}

function parsePctInput(value: string, fallback: number): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n / 100 : fallback;
}

function parseNumInput(value: string, fallback: number): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

export function WinPlanClient({
  orgSlug,
  orgTimezone,
  isSuspended,
  canEdit,
  initialIsDefault,
  initialTodayDate,
  initialSettings,
  initialTotals,
  initialCalibrationTotals,
  initialRolling14d,
}: WinPlanClientProps) {
  const [savedIsDefault, setSavedIsDefault] = useState(initialIsDefault);
  const [savedSettings, setSavedSettings] =
    useState<WinPlanSettingsInput>(initialSettings);

  // Editable form state (percentages stored as display 0–100 strings for ergonomic editing).
  const [electionDate, setElectionDate] = useState(initialSettings.electionDate);
  const [campaignStartDate, setCampaignStartDate] = useState(
    initialSettings.campaignStartDate ?? "",
  );
  const [registeredVoters, setRegisteredVoters] = useState(
    String(initialSettings.registeredVoters),
  );
  const [expectedTurnoutPct, setExpectedTurnoutPct] = useState(
    toPctInput(initialSettings.expectedTurnoutPct),
  );
  const [winThresholdPct, setWinThresholdPct] = useState(
    toPctInput(initialSettings.winThresholdPct),
  );
  const [baselineSupportPct, setBaselineSupportPct] = useState(
    toPctInput(initialSettings.baselineSupportPct),
  );
  const [targetContactRate, setTargetContactRate] = useState(
    toPctInput(initialSettings.targetContactRate),
  );
  const [targetSupportIdRate, setTargetSupportIdRate] = useState(
    toPctInput(initialSettings.targetSupportIdRate),
  );
  const [targetContactsPerShift, setTargetContactsPerShift] = useState(
    String(initialSettings.targetContactsPerShift),
  );
  const [supportIdBuffer, setSupportIdBuffer] = useState(
    String(initialSettings.supportIdBuffer),
  );

  const [totals, setTotals] = useState(initialTotals);
  const [calibrationTotals, setCalibrationTotals] = useState(
    initialCalibrationTotals,
  );
  const [rolling14d, setRolling14d] = useState(initialRolling14d);
  const [todayDate, setTodayDate] = useState(initialTodayDate);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const formEditable = canEdit && !isSuspended;

  const isDirty =
    formEditable &&
    (electionDate !== savedSettings.electionDate ||
      campaignStartDate !== (savedSettings.campaignStartDate ?? "") ||
      registeredVoters !== String(savedSettings.registeredVoters) ||
      expectedTurnoutPct !== toPctInput(savedSettings.expectedTurnoutPct) ||
      winThresholdPct !== toPctInput(savedSettings.winThresholdPct) ||
      baselineSupportPct !== toPctInput(savedSettings.baselineSupportPct) ||
      targetContactRate !== toPctInput(savedSettings.targetContactRate) ||
      targetSupportIdRate !== toPctInput(savedSettings.targetSupportIdRate) ||
      targetContactsPerShift !== String(savedSettings.targetContactsPerShift) ||
      supportIdBuffer !== String(savedSettings.supportIdBuffer));

  useUnsavedChangesWarning(isDirty);

  function handleDiscardChanges() {
    setElectionDate(savedSettings.electionDate);
    setCampaignStartDate(savedSettings.campaignStartDate ?? "");
    setRegisteredVoters(String(savedSettings.registeredVoters));
    setExpectedTurnoutPct(toPctInput(savedSettings.expectedTurnoutPct));
    setWinThresholdPct(toPctInput(savedSettings.winThresholdPct));
    setBaselineSupportPct(toPctInput(savedSettings.baselineSupportPct));
    setTargetContactRate(toPctInput(savedSettings.targetContactRate));
    setTargetSupportIdRate(toPctInput(savedSettings.targetSupportIdRate));
    setTargetContactsPerShift(String(savedSettings.targetContactsPerShift));
    setSupportIdBuffer(String(savedSettings.supportIdBuffer));
    setError(null);
    setFeedback(null);
  }

  const previewSettings = useMemo<WinPlanSettingsInput>(() => {
    const voters = Math.max(
      1,
      Math.round(parseNumInput(registeredVoters, savedSettings.registeredVoters)),
    );
    const turnout = Math.min(
      1,
      Math.max(0.001, parsePctInput(expectedTurnoutPct, savedSettings.expectedTurnoutPct)),
    );
    const threshold = Math.min(
      1,
      Math.max(0.001, parsePctInput(winThresholdPct, savedSettings.winThresholdPct)),
    );
    const baseline = Math.min(
      1,
      Math.max(0, parsePctInput(baselineSupportPct, savedSettings.baselineSupportPct)),
    );
    const contactRate = Math.min(
      1,
      Math.max(0.001, parsePctInput(targetContactRate, savedSettings.targetContactRate)),
    );
    const supportIdRate = Math.min(
      1,
      Math.max(0.001, parsePctInput(targetSupportIdRate, savedSettings.targetSupportIdRate)),
    );
    const contactsPerShift = Math.max(
      0.1,
      parseNumInput(targetContactsPerShift, savedSettings.targetContactsPerShift),
    );
    const buffer = Math.min(
      3,
      Math.max(1, parseNumInput(supportIdBuffer, savedSettings.supportIdBuffer)),
    );

    const safeElectionDate = /^\d{4}-\d{2}-\d{2}$/.test(electionDate)
      ? electionDate
      : savedSettings.electionDate;
    const safeCampaignStart =
      campaignStartDate.trim() === ""
        ? null
        : /^\d{4}-\d{2}-\d{2}$/.test(campaignStartDate.trim())
          ? campaignStartDate.trim()
          : savedSettings.campaignStartDate;

    return {
      electionDate: safeElectionDate,
      campaignStartDate: safeCampaignStart,
      registeredVoters: voters,
      expectedTurnoutPct: turnout,
      winThresholdPct: threshold,
      baselineSupportPct: baseline,
      targetContactRate: contactRate,
      targetSupportIdRate: supportIdRate,
      targetContactsPerShift: contactsPerShift,
      supportIdBuffer: buffer,
    };
  }, [
    electionDate,
    campaignStartDate,
    registeredVoters,
    expectedTurnoutPct,
    winThresholdPct,
    baselineSupportPct,
    targetContactRate,
    targetSupportIdRate,
    targetContactsPerShift,
    supportIdBuffer,
    savedSettings,
  ]);

  const activeSettings = formEditable ? previewSettings : savedSettings;

  const summary = useMemo(() => {
    try {
      return computeWinPlanSummary({
        settings: activeSettings,
        totals,
        calibrationTotals,
        rolling14d,
        todayDate,
      });
    } catch {
      return computeWinPlanSummary({
        settings: savedSettings,
        totals,
        calibrationTotals,
        rolling14d,
        todayDate,
      });
    }
  }, [
    activeSettings,
    savedSettings,
    totals,
    calibrationTotals,
    rolling14d,
    todayDate,
  ]);

  const scenarios = useMemo(() => {
    return computeTurnoutScenarios({
      settings: activeSettings,
      effectiveSupportIdRate: summary.effectiveSupportIdRate,
    });
  }, [activeSettings, summary.effectiveSupportIdRate]);

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formEditable) {
      return;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);

    const payload: WinPlanSettingsInput = {
      electionDate: electionDate.trim(),
      campaignStartDate: campaignStartDate.trim() || null,
      registeredVoters: Number.parseInt(registeredVoters, 10),
      expectedTurnoutPct: Number.parseFloat(expectedTurnoutPct) / 100,
      winThresholdPct: Number.parseFloat(winThresholdPct) / 100,
      baselineSupportPct: Number.parseFloat(baselineSupportPct) / 100,
      targetContactRate: Number.parseFloat(targetContactRate) / 100,
      targetSupportIdRate: Number.parseFloat(targetSupportIdRate) / 100,
      targetContactsPerShift: Number.parseFloat(targetContactsPerShift),
      supportIdBuffer: Number.parseFloat(supportIdBuffer),
    };

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/win-plan`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        settings?: WinPlanSettingsInput;
        isDefault?: boolean;
        todayDate?: string;
        totals?: WinPlanTotals;
        calibrationTotals?: WinPlanCalibrationTotals;
        rolling14d?: WinPlanRolling14d;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to save Win Plan settings.");
        return;
      }

      if (data.settings) {
        setSavedSettings(data.settings);
        setElectionDate(data.settings.electionDate);
        setCampaignStartDate(data.settings.campaignStartDate ?? "");
        setRegisteredVoters(String(data.settings.registeredVoters));
        setExpectedTurnoutPct(toPctInput(data.settings.expectedTurnoutPct));
        setWinThresholdPct(toPctInput(data.settings.winThresholdPct));
        setBaselineSupportPct(toPctInput(data.settings.baselineSupportPct));
        setTargetContactRate(toPctInput(data.settings.targetContactRate));
        setTargetSupportIdRate(toPctInput(data.settings.targetSupportIdRate));
        setTargetContactsPerShift(String(data.settings.targetContactsPerShift));
        setSupportIdBuffer(String(data.settings.supportIdBuffer));
      }
      if (data.todayDate) setTodayDate(data.todayDate);
      if (data.totals) setTotals(data.totals);
      if (data.calibrationTotals) setCalibrationTotals(data.calibrationTotals);
      if (data.rolling14d) setRolling14d(data.rolling14d);
      setSavedIsDefault(false);
      setFeedback("Win Plan saved.");
    } catch {
      setError("Network error while saving Win Plan settings.");
    } finally {
      setSaving(false);
    }
  }

  const calibrationCards: Array<{
    title: string;
    detail: RateCalibrationDetail;
    valueDisplay: string;
    thresholdUnit: string;
  }> = [
    {
      title: "Contact Rate",
      detail: summary.calibration.contactRate,
      valueDisplay: formatPct(summary.effectiveContactRate),
      thresholdUnit: "attempts",
    },
    {
      title: "Support ID Rate",
      detail: summary.calibration.supportIdRate,
      valueDisplay: formatPct(summary.effectiveSupportIdRate),
      thresholdUnit: "contacts",
    },
    {
      title: "Contacts / Volunteer Attendance",
      detail: summary.calibration.contactsPerAttendance,
      valueDisplay: summary.effectiveContactsPerAttendance.toFixed(1),
      thresholdUnit: "attendances",
    },
  ];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
              Goal &amp; Pace Tracker
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--brand-ink)] sm:text-3xl">
              Win Plan
            </h1>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Calendar dates evaluated in {orgTimezone} (today: {todayDate}).
            </p>
          </div>
          <span
            className={`inline-flex rounded-full border px-3.5 py-1.5 text-xs font-bold ${PACE_BADGE_CLASSES[summary.paceHealth]}`}
          >
            {summary.paceHealth}
          </span>
        </div>
      </section>

      {savedIsDefault ? (
        <div
          role="status"
          className="rounded-2xl border border-[var(--brand-primary)]/30 bg-[var(--brand-surface)] px-5 py-4 text-sm text-[var(--brand-ink)]"
        >
          <p className="font-bold text-[var(--brand-primary)]">
            Example defaults — save to set your campaign&apos;s Win Plan
          </p>
          <p className="mt-1 text-xs text-[var(--brand-muted)]">
            {canEdit
              ? "The numbers below (including 50,000 expected voters) are starting examples, not saved campaign data. Adjust them and click Save Win Plan to store your real targets."
              : "Showing example starting benchmarks. A workspace admin can save your official Win Plan."}
          </p>
        </div>
      ) : null}

      {summary.liveRateWarnings.length > 0 ? (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-950"
        >
          <p className="font-bold">Zero live rate fallback active</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs">
            {summary.liveRateWarnings.map((warning) => (
              <li key={warning}>{WARNING_MESSAGES[warning]}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Goal Worksheet KPI Row */}
      <section aria-label="Goal worksheet metrics">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {[
            {
              label: "Win Number",
              value: summary.winNumber.toLocaleString(),
              hint: `of ${summary.expectedBallots.toLocaleString()} est. ballots`,
            },
            {
              label: "Vote Gap",
              value: summary.voteGap.toLocaleString(),
              hint: `Base: ${summary.estimatedBaseVotes.toLocaleString()}`,
            },
            {
              label: "Required Support IDs",
              value: summary.requiredSupportIds.toLocaleString(),
              hint: `${activeSettings.supportIdBuffer.toFixed(2)}× buffer`,
            },
            {
              label: "Required Contacts",
              value: summary.requiredContacts.toLocaleString(),
              hint: `${totals.contacts.toLocaleString()} logged`,
            },
            {
              label: "Required Attempts",
              value: summary.requiredAttempts.toLocaleString(),
              hint: `${totals.attempts.toLocaleString()} logged`,
            },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm"
            >
              <p className="text-[11px] font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
                {kpi.label}
              </p>
              <p className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
                {kpi.value}
              </p>
              <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                {kpi.hint}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Per-Rate Calibration Card (tucked under Advanced) */}
      <details className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
        <summary className="cursor-pointer text-sm font-bold tracking-wider text-[var(--brand-primary)] uppercase">
          Advanced: Rate Calibration
        </summary>
        <p className="mt-2 text-xs text-[var(--brand-muted)]">
          Each rate updates automatically from Field Log entries (excluding{" "}
          <span className="font-mono">other</span> activities
          {activeSettings.campaignStartDate
            ? ` and filtered from ${activeSettings.campaignStartDate}`
            : ""}
          ).
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {calibrationCards.map((card) => {
            const badge = CALIBRATION_BADGE[card.detail.source];
            const progressPct = Math.min(
              100,
              Math.round(
                (card.detail.sampleCurrent / card.detail.sampleThreshold) * 100,
              ),
            );
            return (
              <div
                key={card.title}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-bold text-[var(--brand-ink)]">
                    {card.title}
                  </p>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>
                <p className="mt-2 text-2xl font-bold tracking-tight text-[var(--brand-ink)]">
                  {card.valueDisplay}
                </p>
                <div className="mt-3">
                  <div className="flex items-center justify-between text-[11px] text-[var(--brand-muted)]">
                    <span>Sample progress</span>
                    <span className="font-mono font-semibold">
                      {card.detail.sampleCurrent} / {card.detail.sampleThreshold}{" "}
                      {card.thresholdUnit}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white ring-1 ring-[var(--brand-border)]">
                    <div
                      className="h-full rounded-full bg-[var(--brand-accent)]"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </details>

      {/* Rolling 14-Day Pace Card */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Rolling 14-Day Pace
            </h2>
            <p className="mt-1 text-xs text-[var(--brand-muted)]">
              Inclusive last 14 calendar days ending {todayDate} ({" "}
              <span className="font-mono">other</span> activities excluded from
              volunteer attendances/wk).
            </p>
          </div>
          <span className="rounded-full bg-[var(--brand-surface)] px-3 py-1 font-mono text-xs font-bold text-[var(--brand-primary)]">
            {summary.daysRemaining} days left
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)]">
              Contacts / wk
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {summary.rollingContactsPerWeek}
            </p>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              {rolling14d.contacts.toLocaleString()} in 14d
            </p>
          </div>

          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)]">
              Support IDs / wk
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {summary.rollingSupportPerWeek}
            </p>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              {rolling14d.supportIds.toLocaleString()} in 14d
            </p>
          </div>

          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)]">
              Volunteer attendances/wk
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {summary.rollingAttendancesPerWeek}
            </p>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              {rolling14d.volunteersAttendedForPace.toLocaleString()} contact-eligible in 14d
            </p>
          </div>

          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)]">
              At Current Pace
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {summary.atCurrentPaceContacts.toLocaleString()}
            </p>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              vs. {summary.requiredContacts.toLocaleString()} contacts goal
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)]/50 px-4 py-3.5 text-sm">
          {summary.requiredAttendancesPerWeek !== null &&
          summary.requiredContactsPerWeek !== null ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[var(--brand-ink)]">
                Required weekly pace:{" "}
                <strong className="font-mono">
                  {summary.requiredContactsPerWeek.toLocaleString()} contacts/wk
                </strong>{" "}
                ·{" "}
                <strong className="font-mono">
                  {summary.requiredAttendancesPerWeek} volunteer attendances/wk
                </strong>
              </p>
              <p className="text-xs font-semibold text-[var(--brand-muted)]">
                {summary.weeklyAttendanceGap && summary.weeklyAttendanceGap > 0
                  ? `Gap: +${summary.weeklyAttendanceGap} volunteer attendances/wk needed`
                  : "Attendance pace meets or exceeds weekly target"}
              </p>
            </div>
          ) : (
            <p className="text-[var(--brand-ink)]">
              {summary.paceHealth === "Election Day"
                ? "Election Day — no weekly targets remain. "
                : "No actionable weeks remain. "}
              Remaining goal:{" "}
              <strong className="font-mono">
                {summary.contactsRemaining.toLocaleString()} contacts
              </strong>{" "}
              and{" "}
              <strong className="font-mono">
                {summary.supportIdsRemaining.toLocaleString()} support IDs
              </strong>
              .
            </p>
          )}
        </div>
      </section>

      {/* Turnout Sensitivity Table */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Turnout Sensitivity
        </h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[540px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--brand-border)] text-xs font-semibold text-[var(--brand-muted)] uppercase">
                <th className="px-3 py-2.5">Scenario</th>
                <th className="px-3 py-2.5 text-right">Turnout</th>
                <th className="px-3 py-2.5 text-right">Est. Ballots</th>
                <th className="px-3 py-2.5 text-right">Win Number</th>
                <th className="px-3 py-2.5 text-right">Vote Gap</th>
                <th className="px-3 py-2.5 text-right">Required Contacts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--brand-border)]">
              {scenarios.map((row) => (
                <tr
                  key={row.label}
                  className={
                    row.label === "Base"
                      ? "bg-[var(--brand-surface)]/45 font-semibold"
                      : ""
                  }
                >
                  <td className="px-3 py-2.5 text-[var(--brand-ink)]">
                    {row.label}
                    {row.label === "Low"
                      ? " (−5pp)"
                      : row.label === "High"
                        ? " (+5pp)"
                        : ""}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {formatPct(row.turnoutPct)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {row.expectedBallots.toLocaleString()}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {row.winNumber.toLocaleString()}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {row.voteGap.toLocaleString()}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {row.requiredContacts.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Goal & Benchmark Form */}
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
          <div>
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Goal &amp; Benchmark Settings
            </h2>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              {canEdit
                ? isSuspended
                  ? "Workspace is suspended — Win Plan settings are read-only."
                  : "Changes update the worksheet preview live. Click Save Win Plan to save."
                : "Read-only view. Workspace admins manage Win Plan settings."}
            </p>
          </div>
          {isDirty ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
              Unsaved changes
            </span>
          ) : null}
        </div>

        <form onSubmit={handleSave} className="space-y-5 p-6">
          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
            >
              {error}
            </div>
          ) : null}
          {feedback ? (
            <div
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
            >
              {feedback}
            </div>
          ) : null}

          <div>
            <h3 className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Campaign Basics
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label
                  htmlFor="wp-election-date"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Election Date *
                </label>
                <input
                  id="wp-election-date"
                  type="date"
                  required
                  disabled={!formEditable}
                  value={electionDate}
                  onChange={(e) => setElectionDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-campaign-start"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Campaign Start Date (optional)
                </label>
                <input
                  id="wp-campaign-start"
                  type="date"
                  disabled={!formEditable}
                  value={campaignStartDate}
                  onChange={(e) => setCampaignStartDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-voters"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Expected Voters *
                </label>
                <input
                  id="wp-voters"
                  type="number"
                  min={1}
                  max={100000000}
                  step={1}
                  required
                  disabled={!formEditable}
                  value={registeredVoters}
                  onChange={(e) => setRegisteredVoters(e.target.value)}
                  placeholder="Example: 25000"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-turnout"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Expected Turnout (%) *
                </label>
                <input
                  id="wp-turnout"
                  type="number"
                  min={0.1}
                  max={100}
                  step={0.1}
                  required
                  disabled={!formEditable}
                  value={expectedTurnoutPct}
                  onChange={(e) => setExpectedTurnoutPct(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-win-threshold"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Win Threshold (%) *
                </label>
                <input
                  id="wp-win-threshold"
                  type="number"
                  min={0.1}
                  max={100}
                  step={0.1}
                  required
                  disabled={!formEditable}
                  value={winThresholdPct}
                  onChange={(e) => setWinThresholdPct(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-baseline-support"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Baseline Support (%) *
                </label>
                <input
                  id="wp-baseline-support"
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  required
                  disabled={!formEditable}
                  value={baselineSupportPct}
                  onChange={(e) => setBaselineSupportPct(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-sm disabled:opacity-60"
                />
              </div>
            </div>
          </div>

          <details className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <summary className="cursor-pointer text-xs font-bold tracking-wider text-[var(--brand-primary)] uppercase">
              Advanced Benchmarks
            </summary>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label
                  htmlFor="wp-contact-rate"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Target Contact Rate (%)
                </label>
                <input
                  id="wp-contact-rate"
                  type="number"
                  min={0.1}
                  max={100}
                  step={0.1}
                  required
                  disabled={!formEditable}
                  value={targetContactRate}
                  onChange={(e) => setTargetContactRate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-support-rate"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Target Support ID Rate (%)
                </label>
                <input
                  id="wp-support-rate"
                  type="number"
                  min={0.1}
                  max={100}
                  step={0.1}
                  required
                  disabled={!formEditable}
                  value={targetSupportIdRate}
                  onChange={(e) => setTargetSupportIdRate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-contacts-per-shift"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Target Contacts / Attendance
                </label>
                <input
                  id="wp-contacts-per-shift"
                  type="number"
                  min={0.1}
                  max={100000}
                  step={0.5}
                  required
                  disabled={!formEditable}
                  value={targetContactsPerShift}
                  onChange={(e) => setTargetContactsPerShift(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="wp-buffer"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Support ID Buffer (1.0–3.0)
                </label>
                <input
                  id="wp-buffer"
                  type="number"
                  min={1}
                  max={3}
                  step={0.05}
                  required
                  disabled={!formEditable}
                  value={supportIdBuffer}
                  onChange={(e) => setSupportIdBuffer(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3 text-sm disabled:opacity-60"
                />
              </div>
            </div>
          </details>

          {canEdit ? (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={!formEditable || saving || (!isDirty && !savedIsDefault)}
                className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Win Plan"}
              </button>
              {isDirty ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDiscardChanges}
                  className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                >
                  Discard Changes
                </button>
              ) : !savedIsDefault ? (
                <span className="text-xs text-[var(--brand-muted)]">
                  All changes saved
                </span>
              ) : null}
            </div>
          ) : null}
        </form>
      </section>

      <p className="text-center text-xs text-[var(--brand-muted)]">
        Win Plan figures are operational planning estimates based on aggregate
        activity counts toward user-set goals—not deduplicated unique-voter
        totals or election forecasts.
      </p>
    </div>
  );
}
