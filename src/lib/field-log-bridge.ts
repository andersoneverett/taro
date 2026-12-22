import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  isoCalendarDateSchema,
  MAX_FIELD_LOG_COUNT,
} from "@/lib/validation/win-plan";
import { todayInTimeZone } from "@/lib/win-plan";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BridgeEventOption {
  id: string;
  title: string;
  status: string;
}

export interface BridgeShiftOption {
  id: string;
  event_id: string;
  starts_at: string;
  ends_at: string;
  status: string;
}

export interface ResolvedFieldLogPrefill {
  eventId: string | null;
  shiftId: string | null;
  activityDate: string;
  volunteersAttended: number | null;
  isPrefilled: boolean;
  dateDerivedFromShift: boolean;
  ignoredParams: string[];
}

/**
 * Pure validator for Check-in Bridge query parameters.
 * Strictly ignores unknown, malformed, or cross-org eventId/shiftId values.
 */
export function resolveFieldLogPrefill(params: {
  orgTimezone: string;
  todayDate: string;
  rawEventId?: string | null;
  rawShiftId?: string | null;
  rawDate?: string | null;
  rawVolunteers?: string | null;
  orgEvents: BridgeEventOption[];
  orgShifts: BridgeShiftOption[];
}): ResolvedFieldLogPrefill {
  const {
    orgTimezone,
    todayDate,
    rawEventId,
    rawShiftId,
    rawDate,
    rawVolunteers,
    orgEvents,
    orgShifts,
  } = params;

  const eventMap = new Map(orgEvents.map((e) => [e.id, e]));
  const shiftMap = new Map(orgShifts.map((s) => [s.id, s]));
  const ignoredParams: string[] = [];

  let eventId: string | null = null;
  let shiftId: string | null = null;
  let selectedShift: BridgeShiftOption | null = null;

  if (rawEventId) {
    const trimmed = rawEventId.trim();
    if (UUID_REGEX.test(trimmed) && eventMap.has(trimmed)) {
      eventId = trimmed;
    } else {
      ignoredParams.push("eventId");
    }
  }

  if (rawShiftId) {
    const trimmed = rawShiftId.trim();
    const candidate = UUID_REGEX.test(trimmed) ? shiftMap.get(trimmed) : undefined;
    if (!candidate) {
      ignoredParams.push("shiftId");
    } else if (eventId && candidate.event_id !== eventId) {
      // Mismatched (eventId, shiftId) pair — keep valid eventId, drop shiftId.
      ignoredParams.push("shiftId");
    } else {
      shiftId = candidate.id;
      eventId = candidate.event_id;
      selectedShift = candidate;
    }
  }

  let activityDate = todayDate;
  let dateDerivedFromShift = false;
  let acceptedDate = false;

  if (rawDate) {
    const parsed = isoCalendarDateSchema.safeParse(rawDate);
    if (parsed.success && parsed.data <= todayDate) {
      activityDate = parsed.data;
      acceptedDate = true;
    } else {
      ignoredParams.push("date");
    }
  }

  if (!acceptedDate && selectedShift) {
    const shiftLocalDate = todayInTimeZone(
      orgTimezone,
      new Date(selectedShift.starts_at),
    );
    if (shiftLocalDate <= todayDate) {
      activityDate = shiftLocalDate;
      dateDerivedFromShift = true;
    }
  }

  let volunteersAttended: number | null = null;
  if (rawVolunteers !== undefined && rawVolunteers !== null && rawVolunteers !== "") {
    if (/^\d+$/.test(rawVolunteers.trim())) {
      const parsedCount = Number.parseInt(rawVolunteers.trim(), 10);
      if (
        Number.isSafeInteger(parsedCount) &&
        parsedCount >= 0 &&
        parsedCount <= MAX_FIELD_LOG_COUNT
      ) {
        volunteersAttended = parsedCount;
      } else {
        ignoredParams.push("volunteers");
      }
    } else {
      ignoredParams.push("volunteers");
    }
  }

  const isPrefilled =
    eventId !== null ||
    shiftId !== null ||
    acceptedDate ||
    dateDerivedFromShift ||
    volunteersAttended !== null;

  return {
    eventId,
    shiftId,
    activityDate,
    volunteersAttended,
    isPrefilled,
    dateDerivedFromShift,
    ignoredParams,
  };
}

export interface FieldLogBridgeData {
  orgEvents: BridgeEventOption[];
  orgShifts: BridgeShiftOption[];
  prefill: ResolvedFieldLogPrefill;
  existingShiftEntryCount: number;
  existingShiftLatestDate: string | null;
}

/**
 * Loads org events/shifts, validates incoming Check-in Bridge query params
 * server-side, and checks whether a field_log entry already exists for the
 * validated shiftId (for the non-blocking warning banner).
 */
export async function loadFieldLogBridgeData(params: {
  orgId: string;
  orgTimezone: string;
  todayDate: string;
  rawEventId?: string | null;
  rawShiftId?: string | null;
  rawDate?: string | null;
  rawVolunteers?: string | null;
}): Promise<FieldLogBridgeData> {
  const admin = createSupabaseAdminClient();
  const [{ data: eventRows }, { data: shiftRows }] = await Promise.all([
    admin
      .from("events")
      .select("id, title, status")
      .eq("org_id", params.orgId)
      .order("created_at", { ascending: false })
      .limit(200),
    admin
      .from("shifts")
      .select("id, event_id, starts_at, ends_at, status")
      .eq("org_id", params.orgId)
      .order("starts_at", { ascending: false })
      .limit(500),
  ]);

  const orgEvents: BridgeEventOption[] = eventRows ?? [];
  const orgShifts: BridgeShiftOption[] = shiftRows ?? [];

  const prefill = resolveFieldLogPrefill({
    orgTimezone: params.orgTimezone,
    todayDate: params.todayDate,
    rawEventId: params.rawEventId,
    rawShiftId: params.rawShiftId,
    rawDate: params.rawDate,
    rawVolunteers: params.rawVolunteers,
    orgEvents,
    orgShifts,
  });

  let existingShiftEntryCount = 0;
  let existingShiftLatestDate: string | null = null;

  if (prefill.shiftId) {
    const { data: existingRows, count } = await admin
      .from("field_log")
      .select("activity_date", { count: "exact" })
      .eq("org_id", params.orgId)
      .eq("shift_id", prefill.shiftId)
      .order("activity_date", { ascending: false })
      .limit(1);

    existingShiftEntryCount = count ?? 0;
    existingShiftLatestDate = existingRows?.[0]?.activity_date ?? null;
  }

  return {
    orgEvents,
    orgShifts,
    prefill,
    existingShiftEntryCount,
    existingShiftLatestDate,
  };
}
