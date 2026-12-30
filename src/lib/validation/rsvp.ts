import { z } from "zod";
import { emailSchema } from "@/lib/validation/org";

const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const REFERRAL_CODE_REGEX = /^[a-z0-9]{8,24}$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/g;

export interface SanitizedPublicAttribution {
  source_code: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  referral_code: string | null;
}

function sanitizeOptionalAttrString(
  value: unknown,
  maxLen: number,
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = value.replace(CONTROL_CHARS_REGEX, "").trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, maxLen).trim() || null;
}

/**
 * Tolerant sanitizer for unauthenticated public RSVP attribution inputs.
 * Never throws or rejects an RSVP for malformed, oversized, or non-string values.
 */
export function sanitizePublicAttribution(input: {
  source_code?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  referral_code?: unknown;
}): SanitizedPublicAttribution {
  const rawReferral =
    typeof input.referral_code === "string"
      ? input.referral_code
          .replace(CONTROL_CHARS_REGEX, "")
          .trim()
          .toLowerCase()
      : "";
  const referralCode = REFERRAL_CODE_REGEX.test(rawReferral)
    ? rawReferral
    : null;

  return {
    source_code: sanitizeOptionalAttrString(input.source_code, 64),
    utm_source: sanitizeOptionalAttrString(input.utm_source, 100),
    utm_medium: sanitizeOptionalAttrString(input.utm_medium, 100),
    utm_campaign: sanitizeOptionalAttrString(input.utm_campaign, 100),
    referral_code: referralCode,
  };
}

export const e164PhoneSchema = z
  .union([
    z.string().max(32, "Phone number is too long"),
    z.null(),
    z.undefined(),
  ])
  .transform((value) => {
    if (value === null || value === undefined) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((value) => value === null || E164_PHONE_REGEX.test(value), {
    message:
      "Enter a phone number with country code like +12025550123, or leave it blank.",
  });

const uniqueShiftIdArraySchema = z
  .array(z.string().uuid("Invalid shift ID"))
  .min(1, "Select at least one shift")
  .max(20, "You can select at most 20 shifts at once")
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Duplicate shift IDs are not allowed",
  });

export const publicRsvpSchema = z
  .object({
    first_name: z
      .string()
      .trim()
      .min(1, "First name is required")
      .max(80, "First name is too long"),
    last_name: z
      .string()
      .trim()
      .min(1, "Last name is required")
      .max(80, "Last name is too long"),
    email: emailSchema,
    phone: e164PhoneSchema.optional().default(null),
    shift_ids: uniqueShiftIdArraySchema,
    join_waitlist: z.boolean().optional().default(false),
    turnstile_token: z
      .string()
      .trim()
      .min(1, "Please complete the human verification check")
      .max(4096, "Verification token is too long"),
    source_code: z.unknown().optional(),
    utm_source: z.unknown().optional(),
    utm_medium: z.unknown().optional(),
    utm_campaign: z.unknown().optional(),
    referral_code: z.unknown().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.join_waitlist && data.shift_ids.length !== 1) {
      ctx.addIssue({
        code: "custom",
        path: ["shift_ids"],
        message: "Select exactly one shift to join the waitlist",
      });
    }
  })
  .transform((data) => ({
    ...data,
    ...sanitizePublicAttribution(data),
  }));

export const changeRsvpShiftsSchema = z.object({
  target_shift_ids: uniqueShiftIdArraySchema,
});

export const createEventHostSchema = z
  .object({
    person_id: z.string().uuid("Select a valid supporter"),
    expires_at: z
      .string()
      .trim()
      .refine((v) => Number.isFinite(Date.parse(v)), {
        message: "Enter a valid expiration timestamp",
      })
      .transform((v) => new Date(v).toISOString())
      .optional(),
  })
  .strict();

export const hostCheckInSchema = z
  .object({
    rsvp_id: z.string().uuid("Invalid RSVP ID"),
    status: z.enum(["confirmed", "attended", "no_show"]),
  })
  .strict();

export const hostWalkInSchema = z
  .object({
    shift_id: z.string().uuid("Select a valid shift"),
    idempotency_key: z
      .string()
      .trim()
      .min(8, "Idempotency key must be at least 8 characters")
      .max(128, "Idempotency key is too long"),
    first_name: z
      .string()
      .trim()
      .min(1, "First name is required")
      .max(80, "First name is too long"),
    last_name: z
      .string()
      .trim()
      .min(1, "Last name is required")
      .max(80, "Last name is too long"),
    email: emailSchema,
    phone: e164PhoneSchema.optional().default(null),
  })
  .strict();

export const cancelRsvpSchema = z.object({
  shift_id: z.string().uuid("Invalid shift ID"),
});
