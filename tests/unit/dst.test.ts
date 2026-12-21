import { describe, expect, it } from "vitest";
import { shiftEventShiftsByDays, shiftZonedDateByDays } from "@/lib/dates/dst";

describe("DST-safe date offset helper", () => {
  it("preserves local wall-clock time across US spring-forward (2026-03-08) in America/New_York", () => {
    // 2026-03-07 10:00 EST (UTC-5) = 15:00Z
    // +7 days -> 2026-03-14 10:00 EDT (UTC-4) = 14:00Z
    const shifted = shiftZonedDateByDays(
      "2026-03-07T15:00:00.000Z",
      "America/New_York",
      7,
    );
    expect(shifted).toBe("2026-03-14T14:00:00.000Z");

    const shifts = shiftEventShiftsByDays(
      [
        {
          starts_at: "2026-03-07T15:00:00.000Z",
          ends_at: "2026-03-07T17:00:00.000Z",
          capacity: 20,
        },
      ],
      "America/New_York",
      7,
    );
    expect(shifts).toEqual([
      {
        starts_at: "2026-03-14T14:00:00.000Z",
        ends_at: "2026-03-14T16:00:00.000Z",
        capacity: 20,
      },
    ]);
  });

  it("preserves local wall-clock time across US fall-back (2026-11-01) in America/New_York", () => {
    // 2026-10-31 10:00 EDT (UTC-4) = 14:00Z
    // +7 days -> 2026-11-07 10:00 EST (UTC-5) = 15:00Z
    const shifted = shiftZonedDateByDays(
      "2026-10-31T14:00:00.000Z",
      "America/New_York",
      7,
    );
    expect(shifted).toBe("2026-11-07T15:00:00.000Z");
  });

  it("keeps exact UTC offset in non-DST timezone (America/Phoenix)", () => {
    const shifted = shiftZonedDateByDays(
      "2026-03-07T17:00:00.000Z",
      "America/Phoenix",
      7,
    );
    expect(shifted).toBe("2026-03-14T17:00:00.000Z");
  });
});
