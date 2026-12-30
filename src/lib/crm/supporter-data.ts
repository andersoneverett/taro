import { randomBytes } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export interface OrgStaffOwnerOption {
  person_id: string;
  first_name: string;
  last_name: string;
  role: "admin" | "organizer";
}

/**
 * Loads active staff members (admin/organizer) linked to a `people` row in the org.
 * Matches the exact validation rule enforced by `assign_supporter_owner_and_next_action`.
 */
export async function loadOrgStaffOwners(
  orgId: string,
): Promise<OrgStaffOwnerOption[]> {
  const admin = createSupabaseAdminClient();
  const [membersRes, accountsRes] = await Promise.all([
    admin
      .from("memberships")
      .select("user_id, role")
      .eq("org_id", orgId)
      .in("role", ["admin", "organizer"]),
    admin
      .from("person_accounts")
      .select("user_id, person_id, people!inner(id, first_name, last_name)")
      .eq("org_id", orgId),
  ]);

  if (membersRes.error || accountsRes.error) {
    return [];
  }

  const roleByUser = new Map<string, "admin" | "organizer">();
  for (const m of membersRes.data ?? []) {
    if (m.role === "admin" || m.role === "organizer") {
      roleByUser.set(m.user_id, m.role);
    }
  }

  const seenPersonIds = new Set<string>();
  const owners: OrgStaffOwnerOption[] = [];
  for (const acc of accountsRes.data ?? []) {
    const role = roleByUser.get(acc.user_id);
    if (!role || seenPersonIds.has(acc.person_id)) {
      continue;
    }
    const person = Array.isArray(acc.people) ? acc.people[0] : acc.people;
    if (!person) {
      continue;
    }
    seenPersonIds.add(acc.person_id);
    owners.push({
      person_id: acc.person_id,
      first_name: person.first_name,
      last_name: person.last_name,
      role,
    });
  }

  owners.sort((a, b) => {
    const lastCmp = a.last_name.localeCompare(b.last_name);
    if (lastCmp !== 0) return lastCmp;
    return a.first_name.localeCompare(b.first_name);
  });

  return owners;
}

export function buildOrgReferralUrl(orgSlug: string, code: string): string {
  const baseUrl = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
  return `${baseUrl}/${encodeURIComponent(orgSlug)}?ref=${encodeURIComponent(code)}`;
}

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
  doNotContact?: boolean;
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
  const isLapsed =
    !params.doNotContact &&
    !hasUpcomingConfirmedRsvp &&
    lastEngagedOn < cutoff;

  return {
    has_upcoming_confirmed_rsvp: hasUpcomingConfirmedRsvp,
    last_contacted_on: lastContactedOn,
    last_engaged_on: lastEngagedOn,
    is_lapsed: isLapsed,
    lapsed_days: clampedLapsedDays,
  };
}

export interface SupporterReliabilitySummary {
  attended_count: number;
  no_show_count: number;
  show_rate: number | null;
  is_repeat_volunteer: boolean;
  last_attended_on: string | null;
}

/**
 * Shared Batch C1.5 §4.2 distinct-shift reliability metrics.
 */
export function computeSupporterReliability(params: {
  orgTimezone: string;
  rsvps: ReadonlyArray<{
    shiftId: string;
    status: string;
    shiftStartsAt: string;
  }>;
}): SupporterReliabilitySummary {
  const attendedShifts = new Set<string>();
  const noShowShifts = new Set<string>();
  let lastAttendedOn: string | null = null;

  for (const rsvp of params.rsvps) {
    if (rsvp.status === "attended") {
      attendedShifts.add(rsvp.shiftId);
      const localDate = formatOrgLocalDate(
        rsvp.shiftStartsAt,
        params.orgTimezone,
      );
      if (lastAttendedOn === null || localDate > lastAttendedOn) {
        lastAttendedOn = localDate;
      }
    } else if (rsvp.status === "no_show") {
      noShowShifts.add(rsvp.shiftId);
    }
  }

  const attendedCount = attendedShifts.size;
  const noShowCount = noShowShifts.size;
  const denom = attendedCount + noShowCount;
  const showRate =
    denom > 0 ? Number((attendedCount / denom).toFixed(4)) : null;

  return {
    attended_count: attendedCount,
    no_show_count: noShowCount,
    show_rate: showRate,
    is_repeat_volunteer: attendedCount >= 2,
    last_attended_on: lastAttendedOn,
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
  source_code?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  referrer_person_id?: string | null;
  referral_code?: string | null;
  ward_precinct?: string | null;
  preferred_language?: string | null;
  skills?: string[];
  availability?: string[];
  interests?: string[];
  owner_person_id?: string | null;
  next_action_at?: string | null;
  next_follow_up_at?: string | null;
  next_follow_up_note?: string | null;
  pipeline_stage?: string;
  do_not_call?: boolean;
  do_not_call_at?: string | null;
  do_not_contact?: boolean;
  do_not_contact_at?: string | null;
  bad_email?: boolean;
  bad_phone?: boolean;
  preferred_contact_method?: string | null;
}

/**
 * Strips unsubscribe token hashes/versions before returning person rows to staff APIs.
 */
export function sanitizeStaffPersonRow(
  row: StaffPersonProjection,
): StaffPersonProjection {
  const base: StaffPersonProjection = {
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

  if ("source_code" in row) base.source_code = row.source_code ?? null;
  if ("utm_source" in row) base.utm_source = row.utm_source ?? null;
  if ("utm_medium" in row) base.utm_medium = row.utm_medium ?? null;
  if ("utm_campaign" in row) base.utm_campaign = row.utm_campaign ?? null;
  if ("referrer_person_id" in row)
    base.referrer_person_id = row.referrer_person_id ?? null;
  if ("referral_code" in row) base.referral_code = row.referral_code ?? null;
  if ("ward_precinct" in row) base.ward_precinct = row.ward_precinct ?? null;
  if ("preferred_language" in row)
    base.preferred_language = row.preferred_language ?? null;
  if ("skills" in row) base.skills = row.skills ?? [];
  if ("availability" in row) base.availability = row.availability ?? [];
  if ("interests" in row) base.interests = row.interests ?? [];
  if ("owner_person_id" in row)
    base.owner_person_id = row.owner_person_id ?? null;
  if ("next_action_at" in row) base.next_action_at = row.next_action_at ?? null;
  if ("next_follow_up_at" in row)
    base.next_follow_up_at = row.next_follow_up_at ?? null;
  if ("next_follow_up_note" in row)
    base.next_follow_up_note = row.next_follow_up_note ?? null;
  if ("pipeline_stage" in row) base.pipeline_stage = row.pipeline_stage;
  if ("do_not_call" in row) base.do_not_call = row.do_not_call;
  if ("do_not_call_at" in row) base.do_not_call_at = row.do_not_call_at ?? null;
  if ("do_not_contact" in row) base.do_not_contact = row.do_not_contact;
  if ("do_not_contact_at" in row)
    base.do_not_contact_at = row.do_not_contact_at ?? null;
  if ("bad_email" in row) base.bad_email = row.bad_email;
  if ("bad_phone" in row) base.bad_phone = row.bad_phone;
  if ("preferred_contact_method" in row)
    base.preferred_contact_method = row.preferred_contact_method ?? null;

  return base;
}

const REFERRAL_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Generates an unbiased CSPRNG base36 referral code using rejection sampling.
 */
export function generateCsprngReferralCode(length = 10): string {
  const maxAcceptableByte = 252; // 36 * 7
  let result = "";
  while (result.length < length) {
    const bytes = randomBytes(Math.max(16, length - result.length));
    for (const byte of bytes) {
      if (byte < maxAcceptableByte) {
        result += REFERRAL_ALPHABET[byte % REFERRAL_ALPHABET.length]!;
        if (result.length === length) {
          break;
        }
      }
    }
  }
  return result;
}

export function mapSupporterRpcError(
  error: {
    code?: string;
    message?: string;
  },
  options?: {
    conflictCode?: string;
    conflictMessage?: string;
  },
): { status: number; code: string; error: string } {
  switch (error.code) {
    case "23505":
      return {
        status: 409,
        code: options?.conflictCode ?? "duplicate_email",
        error:
          options?.conflictMessage ??
          "A supporter with this email already exists in this organization",
      };
    case "23503":
      if (error.message?.includes("tag_in_use")) {
        return {
          status: 409,
          code: "tag_in_use",
          error:
            "This tag is referenced by one or more saved segments and cannot be deleted",
        };
      }
      return {
        status: 422,
        code: "validation_error",
        error: error.message || "Referenced record is invalid",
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
