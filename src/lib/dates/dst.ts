interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const parts = formatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type)?.value;
    if (!found) {
      throw new Error(`Missing date part '${type}' for timezone '${timeZone}'`);
    }
    return Number.parseInt(found, 10);
  };

  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: lookup("hour"),
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

/**
 * Computes UTC offset (ms) of `timeZone` at instant `utcMs`, defined as
 * (local wall-clock interpreted as UTC) - utcMs.
 */
function getZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = getZonedParts(new Date(utcMs), timeZone);
  const asUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtcMs - utcMs;
}

/**
 * Shifts an ISO timestamp by `dayOffset` civil days inside `timeZone`,
 * preserving local wall-clock time across DST spring-forward and fall-back.
 */
export function shiftZonedDateByDays(
  isoString: string,
  timeZone: string,
  dayOffset: number,
): string {
  const sourceDate = new Date(isoString);
  if (!Number.isFinite(sourceDate.getTime())) {
    throw new Error(`Invalid timestamp: ${isoString}`);
  }
  if (!Number.isInteger(dayOffset)) {
    throw new Error(`dayOffset must be an integer, received ${dayOffset}`);
  }

  const local = getZonedParts(sourceDate, timeZone);
  const targetWallAsUtcMs = Date.UTC(
    local.year,
    local.month - 1,
    local.day + dayOffset,
    local.hour,
    local.minute,
    local.second,
  );

  // Two-step convergence handles transitions across DST boundaries.
  const firstGuess = targetWallAsUtcMs - getZoneOffsetMs(targetWallAsUtcMs, timeZone);
  const secondGuess = targetWallAsUtcMs - getZoneOffsetMs(firstGuess, timeZone);

  return new Date(secondGuess).toISOString();
}

export interface ShiftTimeInput {
  starts_at: string;
  ends_at: string;
  capacity: number | null;
}

/**
 * Shifts an array of event shifts by `dayOffset` civil days in `timeZone`.
 * If a spring-forward gap collapses ends_at <= starts_at, preserves the original duration.
 */
export function shiftEventShiftsByDays(
  shifts: ReadonlyArray<ShiftTimeInput>,
  timeZone: string,
  dayOffset: number,
): ShiftTimeInput[] {
  return shifts.map((shift) => {
    const startsAt = shiftZonedDateByDays(shift.starts_at, timeZone, dayOffset);
    let endsAt = shiftZonedDateByDays(shift.ends_at, timeZone, dayOffset);

    const startMs = Date.parse(startsAt);
    const endMs = Date.parse(endsAt);
    if (endMs <= startMs) {
      const originalDurationMs =
        Date.parse(shift.ends_at) - Date.parse(shift.starts_at);
      endsAt = new Date(startMs + Math.max(originalDurationMs, 60_000)).toISOString();
    }

    return {
      starts_at: startsAt,
      ends_at: endsAt,
      capacity: shift.capacity,
    };
  });
}
