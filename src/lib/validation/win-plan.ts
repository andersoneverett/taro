import { z } from "zod";
import { parseIsoCalendarDateUtc } from "@/lib/win-plan";

export const FIELD_LOG_ACTIVITY_TYPES = [
  "canvass",
  "phonebank",
  "textbank",
  "other",
] as const;

export type FieldLogActivityType = (typeof FIELD_LOG_ACTIVITY_TYPES)[number];

export const MAX_FIELD_LOG_COUNT = 1_000_000;

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      try {
        parseIsoCalendarDateUtc(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Must be a valid YYYY-MM-DD calendar date." },
  );

export const winPlanSettingsSchema = z
  .object({
    electionDate: isoCalendarDateSchema,
    campaignStartDate: isoCalendarDateSchema.nullable().optional().default(null),
    registeredVoters: z
      .number()
      .int("Registered voters must be a whole number.")
      .min(1, "Registered voters must be at least 1.")
      .max(100_000_000, "Registered voters cannot exceed 100,000,000."),
    expectedTurnoutPct: z
      .number()
      .finite()
      .gt(0, "Expected turnout must be greater than 0.")
      .lte(1, "Expected turnout cannot exceed 1."),
    winThresholdPct: z
      .number()
      .finite()
      .gt(0, "Win threshold must be greater than 0.")
      .lte(1, "Win threshold cannot exceed 1."),
    baselineSupportPct: z
      .number()
      .finite()
      .min(0, "Baseline support cannot be negative.")
      .lte(1, "Baseline support cannot exceed 1."),
    targetContactRate: z
      .number()
      .finite()
      .gt(0, "Target contact rate must be greater than 0.")
      .lte(1, "Target contact rate cannot exceed 1."),
    targetSupportIdRate: z
      .number()
      .finite()
      .gt(0, "Target support ID rate must be greater than 0.")
      .lte(1, "Target support ID rate cannot exceed 1."),
    targetContactsPerShift: z
      .number()
      .finite()
      .gt(0, "Target contacts per volunteer attendance must be greater than 0.")
      .max(100_000, "Target contacts per attendance is unreasonably high."),
    supportIdBuffer: z
      .number()
      .finite()
      .min(1, "Support ID buffer must be at least 1.0.")
      .max(3, "Support ID buffer cannot exceed 3.0."),
  })
  .superRefine((data, ctx) => {
    if (data.campaignStartDate && data.campaignStartDate > data.electionDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["campaignStartDate"],
        message: "Campaign start date must be on or before election date.",
      });
    }
  });

const boundedCountSchema = z
  .number()
  .finite()
  .int("Count must be a whole number.")
  .min(0, "Count cannot be negative.")
  .max(MAX_FIELD_LOG_COUNT, `Count cannot exceed ${MAX_FIELD_LOG_COUNT.toLocaleString()}.`);

const fieldLogBaseObject = z.object({
  activityDate: isoCalendarDateSchema,
  activityType: z.enum(FIELD_LOG_ACTIVITY_TYPES),
  volunteersAttended: boundedCountSchema,
  attempts: boundedCountSchema,
  contacts: boundedCountSchema,
  supportIds: boundedCountSchema,
  notes: z
    .string()
    .trim()
    .max(2000, "Notes cannot exceed 2,000 characters.")
    .optional()
    .default(""),
  eventId: z.string().uuid("Invalid event ID.").nullable().optional().default(null),
  shiftId: z.string().uuid("Invalid shift ID.").nullable().optional().default(null),
});

function refineFieldLogInvariants(
  data: {
    attempts: number;
    contacts: number;
    supportIds: number;
    eventId: string | null;
    shiftId: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.contacts > data.attempts) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["contacts"],
      message: "Contacts cannot exceed attempts.",
    });
  }
  if (data.supportIds > data.contacts) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["supportIds"],
      message: "Support IDs cannot exceed contacts.",
    });
  }
  if (data.shiftId && !data.eventId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shiftId"],
      message: "Selecting a shift requires selecting its event.",
    });
  }
}

export const fieldLogCreateSchema = fieldLogBaseObject
  .extend({
    idempotencyKey: z
      .string()
      .trim()
      .min(1, "Idempotency key is required.")
      .max(128, "Idempotency key cannot exceed 128 characters."),
  })
  .superRefine(refineFieldLogInvariants);

export const fieldLogUpdateSchema = fieldLogBaseObject.superRefine(
  refineFieldLogInvariants,
);

const fieldLogFilterBaseSchema = z.object({
  from: isoCalendarDateSchema.optional(),
  to: isoCalendarDateSchema.optional(),
  activityType: z.enum(FIELD_LOG_ACTIVITY_TYPES).optional(),
  eventId: z.string().uuid("Invalid eventId filter.").optional(),
});

function refineDateRange(
  data: { from?: string; to?: string },
  ctx: z.RefinementCtx,
): void {
  if (data.from && data.to && data.from > data.to) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["from"],
      message: "'from' date must be on or before 'to' date.",
    });
  }
}

export const fieldLogListQuerySchema = fieldLogFilterBaseSchema
  .extend({
    limit: z.coerce
      .number()
      .int()
      .min(1, "limit must be at least 1.")
      .max(200, "limit cannot exceed 200.")
      .optional()
      .default(50),
    offset: z.coerce
      .number()
      .int()
      .min(0, "offset cannot be negative.")
      .optional()
      .default(0),
  })
  .superRefine(refineDateRange);

export const fieldLogExportQuerySchema =
  fieldLogFilterBaseSchema.superRefine(refineDateRange);

export type WinPlanSettingsPayload = z.infer<typeof winPlanSettingsSchema>;
export type FieldLogCreatePayload = z.infer<typeof fieldLogCreateSchema>;
export type FieldLogUpdatePayload = z.infer<typeof fieldLogUpdateSchema>;
export type FieldLogListQuery = z.infer<typeof fieldLogListQuerySchema>;
export type FieldLogExportQuery = z.infer<typeof fieldLogExportQuerySchema>;
