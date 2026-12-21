import { z } from "zod";
import { emailSchema } from "@/lib/validation/org";

const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;

export const e164PhoneSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (value === null || value === undefined) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((value) => value === null || E164_PHONE_REGEX.test(value), {
    message: "Phone must be in E.164 format (e.g. +12025550123) or left blank",
  });

const uniqueShiftIdArraySchema = z
  .array(z.string().uuid("Invalid shift ID"))
  .min(1, "Select at least one shift")
  .max(20, "You can select at most 20 shifts at once")
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Duplicate shift IDs are not allowed",
  });

export const publicRsvpSchema = z.object({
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
  turnstile_token: z
    .string()
    .trim()
    .min(1, "Please complete the human verification check"),
});

export const changeRsvpShiftsSchema = z.object({
  target_shift_ids: uniqueShiftIdArraySchema,
});

export const cancelRsvpSchema = z.object({
  shift_id: z.string().uuid("Invalid shift ID"),
});
