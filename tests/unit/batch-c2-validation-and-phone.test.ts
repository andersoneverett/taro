import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sanitizePhoneForTelHref } from "@/lib/phone";
import {
  DEBRIEF_ISSUE_TAGS,
  createCallScriptSchema,
  createCallSessionSchema,
  createShiftDebriefSchema,
  listCallScriptsQuerySchema,
  mapCallingRpcError,
  populateCallSessionQueueSchema,
  recordCallResultSchema,
  updateCallScriptSchema,
  updateCallSessionSchema,
} from "@/lib/validation/calling";

describe("Stage C2-2: sanitizePhoneForTelHref", () => {
  it("normalizes formatted US 10-digit numbers with +1 prefix", () => {
    expect(sanitizePhoneForTelHref("(555) 234-5678")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("555.234.5678")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("555 234 5678")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("5552345678")).toBe("tel:+15552345678");
  });

  it("preserves valid E.164 international numbers and strips trailing extensions", () => {
    expect(sanitizePhoneForTelHref("+1 (555) 234-5678")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("+44 20 7946 0958")).toBe("tel:+442079460958");
    expect(sanitizePhoneForTelHref("(555) 234-5678 x123")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("555-234-5678 ext 45")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("555-234-5678 ext. 9")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("+1-555-234-5678 extension 404")).toBe("tel:+15552345678");
    expect(sanitizePhoneForTelHref("1234567")).toBe("tel:1234567");
  });

  it("rejects blank, out-of-range, control-char, and URI/dial-string injection values", () => {
    expect(sanitizePhoneForTelHref(null)).toBeNull();
    expect(sanitizePhoneForTelHref(undefined)).toBeNull();
    expect(sanitizePhoneForTelHref("")).toBeNull();
    expect(sanitizePhoneForTelHref("   ")).toBeNull();
    expect(sanitizePhoneForTelHref("123456")).toBeNull(); // too short
    expect(sanitizePhoneForTelHref("+1234567890123456")).toBeNull(); // 16 digits
    expect(sanitizePhoneForTelHref("555-234-5678;postd=99")).toBeNull();
    expect(sanitizePhoneForTelHref("555-234-5678,123")).toBeNull();
    expect(sanitizePhoneForTelHref("555-234-5678#9")).toBeNull();
    expect(sanitizePhoneForTelHref("*675552345678")).toBeNull();
    expect(sanitizePhoneForTelHref("555-234-5678?foo=bar")).toBeNull();
    expect(sanitizePhoneForTelHref("tel:+15552345678")).toBeNull();
    expect(sanitizePhoneForTelHref("javascript:alert(1)")).toBeNull();
    expect(sanitizePhoneForTelHref("555-234-5678\n")).toBeNull();
    expect(sanitizePhoneForTelHref("555-234-5678\u0000")).toBeNull();
  });
});

describe("Stage C2-2: calling Zod schemas & error mapper", () => {
  it("validates script query/create/update schemas strictly", () => {
    expect(listCallScriptsQuerySchema.parse({})).toEqual({ status: "active" });

    expect(
      createCallScriptSchema.parse({
        script_type: "volunteer_recruitment",
        title: "  Weekend Canvass  ",
        body: "Hi, can you join us?",
      }),
    ).toEqual({
      script_type: "volunteer_recruitment",
      title: "Weekend Canvass",
      body: "Hi, can you join us?",
    });

    expect(
      createCallScriptSchema.safeParse({
        script_type: "volunteer_recruitment",
        title: "Ok",
        body: "   ",
      }).success,
    ).toBe(false);

    expect(
      createCallScriptSchema.safeParse({
        script_type: "volunteer_recruitment",
        title: "Ok",
        body: "Hello",
        extra_key: true,
      }).success,
    ).toBe(false);

    expect(updateCallScriptSchema.safeParse({}).success).toBe(false);
    expect(updateCallScriptSchema.safeParse({ status: "archived" }).success).toBe(true);
    expect(updateCallScriptSchema.safeParse({ status: "deleted" }).success).toBe(false);
  });

  it("validates session schemas and rejects target_event_id on call_time", () => {
    const evId = randomUUID();
    expect(
      createCallSessionSchema.safeParse({
        session_type: "volunteer_recruitment",
        title: "Recruit",
        target_event_id: evId,
      }).success,
    ).toBe(true);

    expect(
      createCallSessionSchema.safeParse({
        session_type: "call_time",
        title: "Donor Call Time",
        target_event_id: evId,
      }).success,
    ).toBe(false);

    expect(
      createCallSessionSchema.safeParse({
        session_type: "call_time",
        title: "Donor Call Time",
        max_attempts: 11,
      }).success,
    ).toBe(false);

    expect(updateCallSessionSchema.safeParse({}).success).toBe(false);
    expect(updateCallSessionSchema.safeParse({ status: "completed" }).success).toBe(true);
  });

  it("validates queue population bounds and dedupes person_ids", () => {
    const p1 = randomUUID();
    const parsed = populateCallSessionQueueSchema.parse({
      person_ids: [p1, p1],
    });
    expect(parsed.person_ids).toEqual([p1]);
    expect(parsed.limit).toBe(500);

    expect(populateCallSessionQueueSchema.safeParse({}).success).toBe(false);
    expect(populateCallSessionQueueSchema.safeParse({ person_ids: [] }).success).toBe(false);
    expect(
      populateCallSessionQueueSchema.safeParse({
        segment_id: randomUUID(),
        limit: 501,
      }).success,
    ).toBe(false);
  });

  it("validates recordCallResult callback coupling and pledge bounds", () => {
    const qId = randomUUID();
    expect(
      recordCallResultSchema.safeParse({
        queue_item_id: qId,
        idempotency_key: "key-1",
        disposition: "callback",
      }).success,
    ).toBe(false);

    expect(
      recordCallResultSchema.safeParse({
        queue_item_id: qId,
        idempotency_key: "key-1",
        disposition: "callback",
        callback_at: "2026-12-25T15:00:00Z",
      }).success,
    ).toBe(true);

    expect(
      recordCallResultSchema.safeParse({
        queue_item_id: qId,
        idempotency_key: "key-1",
        disposition: "no_answer",
        callback_at: "2026-12-25T15:00:00Z",
      }).success,
    ).toBe(false);

    expect(
      recordCallResultSchema.safeParse({
        queue_item_id: qId,
        idempotency_key: "key-1",
        disposition: "answered_positive",
        pledge_amount_cents: 0,
      }).success,
    ).toBe(false);
  });

  it("validates shift debrief controlled 11-tag enum, max 6 tags, and event/shift coupling", () => {
    expect(DEBRIEF_ISSUE_TAGS).toHaveLength(11);

    expect(
      createShiftDebriefSchema.safeParse({
        debrief_date: "2026-12-20",
        turnout_vibe: "strong",
        issue_tags: ["housing", "housing", "taxes"],
      }).success,
    ).toBe(true);

    expect(
      createShiftDebriefSchema.safeParse({
        debrief_date: "2026-12-20",
        turnout_vibe: "strong",
        issue_tags: ["unknown_free_text"],
      }).success,
    ).toBe(false);

    expect(
      createShiftDebriefSchema.safeParse({
        debrief_date: "2026-12-20",
        turnout_vibe: "strong",
        issue_tags: [
          "economy_cost_of_living",
          "housing",
          "education_schools",
          "healthcare",
          "taxes",
          "public_safety",
          "other",
        ],
      }).success,
    ).toBe(false);

    expect(
      createShiftDebriefSchema.safeParse({
        debrief_date: "2026-12-20",
        turnout_vibe: "steady",
        shift_id: randomUUID(),
      }).success,
    ).toBe(false);
  });

  it("maps calling RPC errors to accurate HTTP statuses and codes", () => {
    expect(mapCallingRpcError({ code: "P0001", message: "lease_lost" })).toMatchObject({
      status: 409,
      code: "lease_lost",
    });
    expect(mapCallingRpcError({ code: "P0001", message: "dnc_suppressed" })).toMatchObject({
      status: 409,
      code: "dnc_suppressed",
    });
    expect(mapCallingRpcError({ code: "P0001", message: "shift_full" })).toMatchObject({
      status: 409,
      code: "shift_full",
    });
    expect(mapCallingRpcError({ code: "23505", message: "idempotency_conflict" })).toMatchObject({
      status: 409,
      code: "idempotency_conflict",
    });
    expect(mapCallingRpcError({ code: "42501", message: "Forbidden" })).toMatchObject({
      status: 403,
      code: "forbidden",
    });
    expect(mapCallingRpcError({ code: "P0002", message: "Not found" })).toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(mapCallingRpcError({ code: "22023", message: "Bad input" })).toMatchObject({
      status: 422,
      code: "validation_error",
    });
  });
});
