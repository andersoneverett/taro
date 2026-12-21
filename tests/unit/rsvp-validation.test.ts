import { describe, expect, it } from "vitest";
import {
  cancelRsvpSchema,
  changeRsvpShiftsSchema,
  e164PhoneSchema,
  publicRsvpSchema,
} from "@/lib/validation/rsvp";

const SHIFT_A = "11111111-1111-4111-8111-111111111111";
const SHIFT_B = "22222222-2222-4222-8222-222222222222";

describe("Stage 4 RSVP validation schemas", () => {
  it("validates E.164 phone numbers and allows blank/null", () => {
    expect(e164PhoneSchema.parse(undefined)).toBeNull();
    expect(e164PhoneSchema.parse("")).toBeNull();
    expect(e164PhoneSchema.parse("+12025550123")).toBe("+12025550123");
    expect(e164PhoneSchema.safeParse("202-555-0123").success).toBe(false);
    expect(e164PhoneSchema.safeParse("+0123456789").success).toBe(false);
  });

  it("rejects empty or duplicate shift_ids and missing turnstile_token", () => {
    expect(
      publicRsvpSchema.safeParse({
        first_name: "Ada",
        last_name: "Lovelace",
        email: "ADA@EXAMPLE.COM",
        phone: "+12025550199",
        shift_ids: [],
        turnstile_token: "tok",
      }).success,
    ).toBe(false);

    expect(
      publicRsvpSchema.safeParse({
        first_name: "Ada",
        last_name: "Lovelace",
        email: "ADA@EXAMPLE.COM",
        shift_ids: [SHIFT_A, SHIFT_A],
        turnstile_token: "tok",
      }).success,
    ).toBe(false);

    expect(
      publicRsvpSchema.safeParse({
        first_name: "Ada",
        last_name: "Lovelace",
        email: "ADA@EXAMPLE.COM",
        shift_ids: [SHIFT_A],
        turnstile_token: "",
      }).success,
    ).toBe(false);

    const valid = publicRsvpSchema.safeParse({
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ADA@EXAMPLE.COM",
      phone: "+12025550199",
      shift_ids: [SHIFT_A, SHIFT_B],
      turnstile_token: "ok-token",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.email).toBe("ada@example.com");
    }
  });

  it("validates changeRsvpShiftsSchema and cancelRsvpSchema", () => {
    expect(
      changeRsvpShiftsSchema.safeParse({ target_shift_ids: [SHIFT_A] }).success,
    ).toBe(true);
    expect(
      changeRsvpShiftsSchema.safeParse({ target_shift_ids: [SHIFT_A, SHIFT_A] }).success,
    ).toBe(false);
    expect(cancelRsvpSchema.safeParse({ shift_id: SHIFT_A }).success).toBe(true);
    expect(cancelRsvpSchema.safeParse({ shift_id: "not-a-uuid" }).success).toBe(false);
  });
});
