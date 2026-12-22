import { z } from "zod";
import { emailSchema } from "@/lib/validation/org";
import { e164PhoneSchema } from "@/lib/validation/rsvp";

export const SUPPORTER_ACTIVITY_TYPES = [
  "yard_sign",
  "house_party",
  "donation_pledge",
  "endorsement",
  "outreach_touch",
  "custom",
] as const;

export type SupporterActivityType = (typeof SUPPORTER_ACTIVITY_TYPES)[number];

export const SUPPORTER_ACTIVITY_STATUSES = [
  "planned",
  "completed",
  "cancelled",
] as const;

export type SupporterActivityStatus =
  (typeof SUPPORTER_ACTIVITY_STATUSES)[number];

export const SUPPORTER_ACTIVITY_VISIBILITIES = [
  "staff_only",
  "supporter_visible",
] as const;

export type SupporterActivityVisibility =
  (typeof SUPPORTER_ACTIVITY_VISIBILITIES)[number];

export const SUPPORTER_FILTER_TYPES = [
  "all",
  "volunteer",
  "attended",
  "yard_sign",
  "house_party",
  "endorsement",
  "donation_pledge",
  "portal",
  "lapsed",
] as const;

export type SupporterFilterType = (typeof SUPPORTER_FILTER_TYPES)[number];

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      const match = ISO_DATE_REGEX.exec(value);
      if (!match) {
        return false;
      }
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      if (month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
      }
      const dt = new Date(Date.UTC(year, month - 1, day));
      return (
        dt.getUTCFullYear() === year &&
        dt.getUTCMonth() === month - 1 &&
        dt.getUTCDate() === day
      );
    },
    { message: "Date must be a valid YYYY-MM-DD calendar date" },
  );

export const createSupporterSchema = z.object({
  first_name: z
    .string()
    .trim()
    .min(1, "First name is required")
    .max(100, "First name must be at most 100 characters"),
  last_name: z
    .string()
    .trim()
    .min(1, "Last name is required")
    .max(100, "Last name must be at most 100 characters"),
  email: emailSchema,
  phone: e164PhoneSchema.optional().default(null),
  notes: z
    .string()
    .max(4000, "Notes must be at most 4000 characters")
    .optional()
    .default(""),
});

export const updateSupporterSchema = z.object({
  first_name: z
    .string()
    .trim()
    .min(1, "First name is required")
    .max(100, "First name must be at most 100 characters"),
  last_name: z
    .string()
    .trim()
    .min(1, "Last name is required")
    .max(100, "Last name must be at most 100 characters"),
  phone: e164PhoneSchema.optional().default(null),
  notes: z
    .string()
    .max(4000, "Notes must be at most 4000 characters")
    .optional()
    .default(""),
});

const amountCentsSchema = z
  .union([
    z
      .number()
      .int("Amount must be a whole number of cents")
      .min(1, "Amount must be greater than zero")
      .max(100_000_000, "Amount exceeds maximum allowed value"),
    z.null(),
    z.undefined(),
  ])
  .transform((value) => (value === undefined ? null : value));

export const createSupporterActivitySchema = z
  .object({
    activity_type: z.enum(SUPPORTER_ACTIVITY_TYPES),
    status: z.enum(SUPPORTER_ACTIVITY_STATUSES).optional().default("completed"),
    occurred_on: isoCalendarDateSchema,
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(160, "Title must be at most 160 characters"),
    notes: z
      .string()
      .max(2000, "Notes must be at most 2000 characters")
      .optional()
      .default(""),
    amount_cents: amountCentsSchema,
    visibility: z
      .enum(SUPPORTER_ACTIVITY_VISIBILITIES)
      .optional()
      .default("staff_only"),
  })
  .superRefine((val, ctx) => {
    if (val.activity_type === "donation_pledge" && val.amount_cents === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["amount_cents"],
        message: "Donation pledges require an amount",
      });
    }
    if (val.activity_type !== "donation_pledge" && val.amount_cents !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["amount_cents"],
        message: "Only donation pledges may include an amount",
      });
    }
  });

export const updateSupporterActivitySchema = z
  .object({
    activity_type: z.enum(SUPPORTER_ACTIVITY_TYPES).optional(),
    status: z.enum(SUPPORTER_ACTIVITY_STATUSES),
    occurred_on: isoCalendarDateSchema,
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(160, "Title must be at most 160 characters"),
    notes: z
      .string()
      .max(2000, "Notes must be at most 2000 characters")
      .optional()
      .default(""),
    amount_cents: amountCentsSchema,
    visibility: z.enum(SUPPORTER_ACTIVITY_VISIBILITIES),
  })
  .superRefine((val, ctx) => {
    if (val.activity_type !== undefined) {
      if (
        val.activity_type === "donation_pledge" &&
        val.amount_cents === null
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amount_cents"],
          message: "Donation pledges require an amount",
        });
      }
      if (
        val.activity_type !== "donation_pledge" &&
        val.amount_cents !== null
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amount_cents"],
          message: "Only donation pledges may include an amount",
        });
      }
    }
  });

export function validateActivityOccurredOnForOrgToday(
  status: SupporterActivityStatus,
  occurredOn: string,
  orgToday: string,
): { ok: true } | { ok: false; message: string } {
  if (status === "completed" && occurredOn > orgToday) {
    return {
      ok: false,
      message: "Completed activities cannot have a future occurred_on date",
    };
  }
  return { ok: true };
}

export const updateMemberCapabilitiesSchema = z.object({
  can_call_time: z.boolean(),
});

const supporterFilterInputSchema = z
  .enum([...SUPPORTER_FILTER_TYPES, "portal_activated"])
  .transform(
    (value): SupporterFilterType =>
      value === "portal_activated" ? "portal" : value,
  );

export const supporterDirectoryQuerySchema = z.object({
  search: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((value) => {
      if (value === null || value === undefined) {
        return null;
      }
      const trimmed = value.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((value) => value === null || value.length <= 120, {
      message: "Search query must be at most 120 characters",
    }),
  type: supporterFilterInputSchema.optional().default("all"),
  lapsed_days: z.coerce
    .number()
    .int("lapsed_days must be an integer")
    .min(7, "lapsed_days must be between 7 and 365")
    .max(365, "lapsed_days must be between 7 and 365")
    .optional()
    .default(30),
  page: z.coerce
    .number()
    .int("page must be an integer")
    .min(1, "page must be at least 1")
    .optional()
    .default(1),
  page_size: z.coerce
    .number()
    .int("page_size must be an integer")
    .min(1, "page_size must be between 1 and 100")
    .max(100, "page_size must be between 1 and 100")
    .optional()
    .default(25),
});

export const supporterAccessRequestSchema = z.object({
  email: emailSchema,
  turnstile_token: z
    .string()
    .trim()
    .min(1, "Please complete the human verification check"),
});
