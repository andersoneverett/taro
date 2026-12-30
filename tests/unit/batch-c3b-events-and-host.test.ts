import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildOutboxEmailContent } from "@/lib/email/templates";
import { scrubPiiString } from "@/lib/logger";
import { deriveVersionedToken, isKeyVersionAllowed } from "@/lib/tokens";
import {
  cancelEventSeriesSchema,
  createEventSeriesSchema,
  patchShiftSchema,
  updateEventSeriesSchema,
} from "@/lib/validation/event";
import {
  createEventHostSchema,
  hostCheckInSchema,
  hostWalkInSchema,
  publicRsvpSchema,
} from "@/lib/validation/rsvp";

const TEST_SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "2": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
};

describe("Stage C3b-2 unit tests: tokens, logger redaction, email templates, Zod schemas", () => {
  it("derives deterministic host_checkin tokens distinct from manage tokens", () => {
    const rowId = randomUUID();
    const hostTok = deriveVersionedToken({
      purpose: "host_checkin",
      keyVersion: 1,
      rowId,
      secrets: TEST_SECRETS,
    });
    const manageTok = deriveVersionedToken({
      purpose: "manage",
      keyVersion: 1,
      rowId,
      secrets: TEST_SECRETS,
    });
    expect(hostTok.rawToken).not.toBe(manageTok.rawToken);
    expect(hostTok.tokenHash).not.toBe(manageTok.tokenHash);
    expect(isKeyVersionAllowed(1, 2)).toBe(false);
    expect(isKeyVersionAllowed(2, 2)).toBe(true);
  });

  it("redacts /h/<token> and /api/host/<token> paths in logger output", () => {
    expect(scrubPiiString("GET /h/abcDEF_123-xyz 200")).toBe(
      "GET /h/[REDACTED] 200",
    );
    expect(scrubPiiString("POST /api/host/abcDEF_123-xyz/walk-in 201")).toBe(
      "POST /api/host/[REDACTED]/walk-in 201",
    );
  });

  it("renders waitlist_joined and waitlist_promoted emails with volunteer copy and manage link", () => {
    const shifts = [
      {
        shift_id: randomUUID(),
        sequence: 0,
        starts_at: "2027-02-01T15:00:00.000Z",
        ends_at: "2027-02-01T17:00:00.000Z",
      },
    ];

    const joined = buildOutboxEmailContent({
      kind: "waitlist_joined",
      orgName: "Metro Neighbors",
      eventTitle: "Weekend Canvass",
      timeZone: "America/New_York",
      recipientFirstName: "Pat",
      shifts,
    });
    expect(joined.subject).toContain("Waitlist confirmed");
    expect(joined.text).toContain("on the waitlist");
    expect(joined.text).toContain("volunteering");
    expect(joined.text).not.toContain("Manage your RSVP");

    const promoted = buildOutboxEmailContent({
      kind: "waitlist_promoted",
      orgName: "Metro Neighbors",
      eventTitle: "Weekend Canvass",
      timeZone: "America/New_York",
      recipientFirstName: "Pat",
      addressText: "100 Main St",
      shifts,
      manageUrl: "https://app.example.org/m/tok123",
    });
    expect(promoted.subject).toContain("Spot opened");
    expect(promoted.html).toContain("100 Main St");
    expect(promoted.html).toContain("https://app.example.org/m/tok123");
  });

  it("validates strict series, shift settings, waitlist RSVP, and host schemas", () => {
    expect(
      createEventSeriesSchema.safeParse({
        title: "Weekly Canvass",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "123 Elm St",
        recurrence_rule: "weekly",
        occurrence_count: 4,
        anchor_local_date: "2027-01-15",
        local_start_time: "10:00",
        duration_minutes: 120,
        timezone: "America/New_York",
      }).success,
    ).toBe(true);

    // Virtual series missing join_url fails location matrix.
    expect(
      createEventSeriesSchema.safeParse({
        title: "Virtual Call",
        event_type: "phonebank",
        location_type: "virtual",
        recurrence_rule: "weekly",
        occurrence_count: 2,
        anchor_local_date: "2027-01-15",
        local_start_time: "18:00",
        duration_minutes: 90,
        timezone: "America/New_York",
      }).success,
    ).toBe(false);

    expect(updateEventSeriesSchema.safeParse({}).success).toBe(false);
    expect(cancelEventSeriesSchema.safeParse({ unknown: true }).success).toBe(false);
    expect(patchShiftSchema.safeParse({ waitlist_enabled: true }).success).toBe(true);

    // join_waitlist requires exactly 1 shift_id.
    const twoShifts = publicRsvpSchema.safeParse({
      first_name: "A",
      last_name: "B",
      email: "a@example.com",
      shift_ids: [randomUUID(), randomUUID()],
      join_waitlist: true,
      turnstile_token: "ok",
    });
    expect(twoShifts.success).toBe(false);

    expect(
      createEventHostSchema.safeParse({ person_id: randomUUID(), extra: 1 }).success,
    ).toBe(false);
    expect(
      hostCheckInSchema.safeParse({ rsvp_id: randomUUID(), status: "cancelled" })
        .success,
    ).toBe(false);
    expect(
      hostWalkInSchema.safeParse({
        shift_id: randomUUID(),
        idempotency_key: "walkin-key-1234",
        first_name: "Sam",
        last_name: "Rivera",
        email: "sam@example.com",
      }).success,
    ).toBe(true);
  });
});
