export function formatOrgLocalDate(
  input: Date | string,
  timezone: string,
): string {
  const date = typeof input === "string" ? new Date(input) : input;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function subtractDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

export interface SupporterEngagementSummary {
  has_upcoming_confirmed_rsvp: boolean;
  last_contacted_on: string | null;
  last_engaged_on: string;
  is_lapsed: boolean;
  lapsed_days: number;
}

/**
 * Shared Batch C1 §4 org-local engagement & lapsed formula.
 * Strictly excludes `donation_pledge` from engagement/lapsed signals
 * so hidden financial records can never leak via timestamps.
 */
export function computeSupporterEngagement(params: {
  createdAt: string;
  orgTimezone: string;
  orgToday: string;
  lapsedDays: number;
  rsvps: ReadonlyArray<{
    status: string;
    shiftStatus: string;
    shiftStartsAt: string;
  }>;
  activities: ReadonlyArray<{
    activityType: string;
    status: string;
    occurredOn: string;
  }>;
}): SupporterEngagementSummary {
  const clampedLapsedDays = Math.max(
    7,
    Math.min(365, Math.trunc(params.lapsedDays || 30)),
  );

  let hasUpcomingConfirmedRsvp = false;
  let maxRsvpEngagedOn: string | null = null;

  for (const rsvp of params.rsvps) {
    const shiftLocalDate = formatOrgLocalDate(
      rsvp.shiftStartsAt,
      params.orgTimezone,
    );
    if (
      rsvp.status === "confirmed" &&
      rsvp.shiftStatus === "active" &&
      shiftLocalDate >= params.orgToday
    ) {
      hasUpcomingConfirmedRsvp = true;
    }
    if (
      rsvp.status === "attended" ||
      (rsvp.status === "confirmed" && shiftLocalDate <= params.orgToday)
    ) {
      if (maxRsvpEngagedOn === null || shiftLocalDate > maxRsvpEngagedOn) {
        maxRsvpEngagedOn = shiftLocalDate;
      }
    }
  }

  let maxActivityEngagedOn: string | null = null;
  let lastContactedOn: string | null = null;

  for (const act of params.activities) {
    if (
      act.status === "completed" &&
      act.activityType !== "donation_pledge" &&
      act.occurredOn <= params.orgToday
    ) {
      if (
        maxActivityEngagedOn === null ||
        act.occurredOn > maxActivityEngagedOn
      ) {
        maxActivityEngagedOn = act.occurredOn;
      }
      if (act.activityType === "outreach_touch") {
        if (lastContactedOn === null || act.occurredOn > lastContactedOn) {
          lastContactedOn = act.occurredOn;
        }
      }
    }
  }

  const createdLocalDate = formatOrgLocalDate(
    params.createdAt,
    params.orgTimezone,
  );
  let lastEngagedOn = createdLocalDate;
  if (maxRsvpEngagedOn !== null && maxRsvpEngagedOn > lastEngagedOn) {
    lastEngagedOn = maxRsvpEngagedOn;
  }
  if (maxActivityEngagedOn !== null && maxActivityEngagedOn > lastEngagedOn) {
    lastEngagedOn = maxActivityEngagedOn;
  }

  const cutoff = subtractDaysIso(params.orgToday, clampedLapsedDays);
  const isLapsed = !hasUpcomingConfirmedRsvp && lastEngagedOn < cutoff;

  return {
    has_upcoming_confirmed_rsvp: hasUpcomingConfirmedRsvp,
    last_contacted_on: lastContactedOn,
    last_engaged_on: lastEngagedOn,
    is_lapsed: isLapsed,
    lapsed_days: clampedLapsedDays,
  };
}

export interface StaffPersonProjection {
  id: string;
  org_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  notes: string;
  reminders_opt_out: boolean;
  sms_consent: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Strips unsubscribe token hashes/versions before returning person rows to staff APIs.
 */
export function sanitizeStaffPersonRow(row: StaffPersonProjection): StaffPersonProjection {
  return {
    id: row.id,
    org_id: row.org_id,
    first_name: row.first_name,
    last_name: row.last_name,
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    reminders_opt_out: row.reminders_opt_out,
    sms_consent: row.sms_consent,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapSupporterRpcError(error: {
  code?: string;
  message?: string;
}): { status: number; code: string; error: string } {
  switch (error.code) {
    case "23505":
      return {
        status: 409,
        code: "duplicate_email",
        error: "A supporter with this email already exists in this organization",
      };
    case "42501":
      return {
        status: 403,
        code: "forbidden",
        error: error.message || "Insufficient privilege",
      };
    case "P0002":
      return {
        status: 404,
        code: "not_found",
        error: error.message || "Record not found",
      };
    case "23514":
    case "22023":
      return {
        status: 422,
        code: "validation_error",
        error: error.message || "Invalid input",
      };
    default:
      return {
        status: 500,
        code: "internal_error",
        error: "Failed to process supporter operation",
      };
  }
}
