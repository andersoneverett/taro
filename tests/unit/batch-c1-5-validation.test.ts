import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { publicRsvpSchema } from "@/lib/validation/rsvp";
import {
  createSavedSegmentSchema,
  createSupporterActivitySchema,
  createSupporterTagSchema,
  deleteExternalIdSchema,
  normalizedSupporterTextArraySchema,
  sanitizePublicAttribution,
  segmentFilterSpecSchema,
  setPersonTagsSchema,
  slugifyTagName,
  updateSavedSegmentSchema,
  updateSupporterActivitySchema,
  updateSupporterAssignmentSchema,
  upsertExternalIdSchema,
  validateActivityFulfilledOnForOrgToday,
} from "@/lib/validation/supporters";

describe("Batch C1.5 Stage C1.5-2: Validation & Attribution Sanitizers", () => {
  it("validates segmentFilterSpecSchema strictly across all 14 allowlisted keys and rejects unknown keys & all_including_dnc", () => {
    const ownerId = randomUUID();
    const tagId = randomUUID();
    const valid = segmentFilterSpecSchema.safeParse({
      tag_ids: [tagId],
      activity_type: "portal_activated",
      lapsed_days: 45,
      source_code: "  flyer-1 ",
      pipeline_stage: "leader",
      owner_person_id: ownerId,
      ward_precinct: "Ward 4",
      preferred_language: "es",
      skill: "  Spanish ",
      availability: "Weekends",
      interest: "Housing",
      min_show_rate: 0.75,
      repeat_only: true,
      contactable_channel: "phone",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.activity_type).toBe("portal");
      expect(valid.data.source_code).toBe("flyer-1");
      expect(valid.data.skill).toBe("spanish");
      expect(valid.data.availability).toBe("weekends");
      expect(valid.data.interest).toBe("housing");
    }

    // Unknown key rejected
    expect(
      segmentFilterSpecSchema.safeParse({ unknown_key: "x" }).success,
    ).toBe(false);

    // all_including_dnc rejected
    expect(
      segmentFilterSpecSchema.safeParse({
        contactable_channel: "all_including_dnc",
      }).success,
    ).toBe(false);

    // Client-supplied requires_financial_access rejected on create/update
    expect(
      createSavedSegmentSchema.safeParse({
        name: "My Segment",
        filter_spec: {},
        requires_financial_access: false,
      }).success,
    ).toBe(false);
    expect(
      updateSavedSegmentSchema.safeParse({
        name: "My Segment",
        filter_spec: {},
        requires_financial_access: true,
      }).success,
    ).toBe(false);

    // Too many tags (>10) rejected
    expect(
      segmentFilterSpecSchema.safeParse({
        tag_ids: Array.from({ length: 11 }, () => randomUUID()),
      }).success,
    ).toBe(false);
  });

  it("normalizes supporter text arrays (trim, lowercase, dedupe, bounds)", () => {
    const schema = normalizedSupporterTextArraySchema(3);
    const ok = schema.safeParse(["  Spanish ", "spanish", "DRIVING", "Canvass"]);
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual(["spanish", "driving", "canvass"]);
    }

    expect(schema.safeParse(["   "]).success).toBe(false);
    expect(schema.safeParse(["a".repeat(41)]).success).toBe(false);
    expect(schema.safeParse(["one", "two", "three", "four"]).success).toBe(false);
  });

  it("validates tags, person tag assignment, external IDs, and assignment schemas", () => {
    expect(slugifyTagName("  Ward 4 — Captains! ")).toBe("ward-4-captains");

    const tag = createSupporterTagSchema.safeParse({
      name: "Ward 4 Captain",
      color: "#5b3e8c",
    });
    expect(tag.success).toBe(true);
    if (tag.success) {
      expect(tag.data).toEqual({
        name: "Ward 4 Captain",
        slug: "ward-4-captain",
        color: "#5B3E8C",
      });
    }

    expect(
      createSupporterTagSchema.safeParse({
        name: "Bad Slug",
        slug: "NO SPACES!",
      }).success,
    ).toBe(false);
    expect(
      createSupporterTagSchema.safeParse({
        name: "Bad Color",
        color: "purple",
      }).success,
    ).toBe(false);

    // setPersonTagsSchema deduplicates & caps at 20
    const dupUuid = randomUUID();
    const tagsOk = setPersonTagsSchema.safeParse({
      tag_ids: [dupUuid, dupUuid],
    });
    expect(tagsOk.success).toBe(true);
    if (tagsOk.success) {
      expect(tagsOk.data.tag_ids).toEqual([dupUuid]);
    }
    expect(
      setPersonTagsSchema.safeParse({
        tag_ids: Array.from({ length: 21 }, () => randomUUID()),
      }).success,
    ).toBe(false);

    // External IDs
    expect(
      upsertExternalIdSchema.safeParse({
        system: "actblue",
        external_id: "  AB-123  ",
      }),
    ).toMatchObject({
      success: true,
      data: { system: "actblue", external_id: "AB-123" },
    });
    expect(
      upsertExternalIdSchema.safeParse({
        system: "other",
        external_id: "123",
      }).success,
    ).toBe(false);
    expect(deleteExternalIdSchema.safeParse({ system: "ngp" }).success).toBe(
      true,
    );

    // Assignment
    expect(
      updateSupporterAssignmentSchema.safeParse({
        owner_person_id: null,
        next_action_at: "2027-01-15",
        pipeline_stage: "active",
      }).success,
    ).toBe(true);
    expect(
      updateSupporterAssignmentSchema.safeParse({
        owner_person_id: null,
        next_action_at: null,
        pipeline_stage: "lapsed",
      }).success,
    ).toBe(false);
  });

  it("enforces fulfilled_on rules on supporter activity schemas and org-today check", () => {
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "donation_pledge",
        status: "completed",
        occurred_on: "2026-12-20",
        fulfilled_on: "2026-12-21",
        title: "Fulfilled pledge",
        amount_cents: 5000,
      }).success,
    ).toBe(true);

    // planned pledge cannot have fulfilled_on
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "donation_pledge",
        status: "planned",
        occurred_on: "2026-12-20",
        fulfilled_on: "2026-12-20",
        title: "Planned pledge",
        amount_cents: 5000,
      }).success,
    ).toBe(false);

    // non-pledge cannot have fulfilled_on
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: "2026-12-20",
        fulfilled_on: "2026-12-20",
        title: "Sign",
      }).success,
    ).toBe(false);

    // update schema rejects fulfilled_on when status is cancelled
    expect(
      updateSupporterActivitySchema.safeParse({
        status: "cancelled",
        occurred_on: "2026-12-20",
        fulfilled_on: "2026-12-20",
        title: "Cancelled",
        amount_cents: 5000,
        visibility: "staff_only",
      }).success,
    ).toBe(false);

    // org-today guard
    expect(
      validateActivityFulfilledOnForOrgToday(
        "donation_pledge",
        "completed",
        "2026-12-23",
        "2026-12-22",
      ).ok,
    ).toBe(false);
    expect(
      validateActivityFulfilledOnForOrgToday(
        "donation_pledge",
        "completed",
        "2026-12-22",
        "2026-12-22",
      ).ok,
    ).toBe(true);
  });

  it("tolerantly sanitizes public RSVP attribution without ever rejecting malformed inputs", () => {
    const clean = sanitizePublicAttribution({
      source_code: "  flyer\u0000\u0007\n-" + "x".repeat(120),
      utm_source: "ig\r\n" + "y".repeat(150),
      utm_medium: 12345,
      utm_campaign: { nested: true },
      referral_code: "  REF12345ab\u0000 ",
    });
    expect(clean.source_code?.length).toBe(64);
    expect(clean.source_code).not.toMatch(/[\u0000-\u001F\u007F]/);
    expect(clean.utm_source?.length).toBe(100);
    expect(clean.utm_source).not.toMatch(/[\u0000-\u001F\u007F]/);
    expect(clean.utm_medium).toBeNull();
    expect(clean.utm_campaign).toBeNull();
    expect(clean.referral_code).toBe("ref12345ab");

    expect(
      sanitizePublicAttribution({ referral_code: "bad-code!" }).referral_code,
    ).toBeNull();

    const parsedRsvp = publicRsvpSchema.safeParse({
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ada@example.com",
      shift_ids: [randomUUID()],
      turnstile_token: "tok",
      source_code: ["not", "a", "string"],
      utm_source: "z".repeat(500),
      referral_code: "short",
    });
    expect(parsedRsvp.success).toBe(true);
    if (parsedRsvp.success) {
      expect(parsedRsvp.data.source_code).toBeNull();
      expect(parsedRsvp.data.utm_source?.length).toBe(100);
      expect(parsedRsvp.data.referral_code).toBeNull();
    }
  });
});
