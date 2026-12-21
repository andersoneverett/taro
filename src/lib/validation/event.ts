import { z } from "zod";
import { optionalHttpsUrlSchema } from "@/lib/validation/org";

export const eventTypeSchema = z.enum([
  "canvass",
  "phonebank",
  "meeting",
  "training",
  "fundraiser",
  "other",
]);

export const locationTypeSchema = z.enum(["in_person", "virtual", "hybrid"]);
export const eventVisibilitySchema = z.enum(["public", "unlisted"]);
export const editableEventStatusSchema = z.enum(["draft", "published"]);

export type EventLocationType = z.infer<typeof locationTypeSchema>;

const isoDatetimeSchema = z
  .string()
  .trim()
  .min(1, "Timestamp is required")
  .refine((value) => Number.isFinite(Date.parse(value)), {
    message: "Must be a valid ISO timestamp",
  })
  .transform((value) => new Date(value).toISOString());

export const capacitySchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (value === null || value === undefined || value === "") {
      return null;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "") {
        return null;
      }
      return Number(trimmed);
    }
    return value;
  })
  .refine(
    (value) => value === null || (Number.isInteger(value) && value > 0),
    { message: "Capacity must be a positive whole number or blank for unlimited" },
  );

const optionalTrimmedTextSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (value === null || value === undefined) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  });

export interface EventLocationState {
  location_type: EventLocationType;
  address_text: string | null;
  join_url: string | null;
}

export interface LocationValidationIssue {
  field: "address_text" | "join_url";
  message: string;
}

/**
 * Validates the V0.1 location matrix against a complete (or merged) event state:
 * - in_person -> requires address_text
 * - virtual   -> requires https:// join_url
 * - hybrid    -> requires both
 */
export function validateEventLocationState(
  state: EventLocationState,
): LocationValidationIssue[] {
  const issues: LocationValidationIssue[] = [];
  const hasAddress = Boolean(state.address_text && state.address_text.trim().length > 0);
  const hasJoinUrl = Boolean(state.join_url && state.join_url.trim().length > 0);

  if (
    (state.location_type === "in_person" || state.location_type === "hybrid") &&
    !hasAddress
  ) {
    issues.push({
      field: "address_text",
      message: `address_text is required for ${state.location_type} events`,
    });
  }

  if (
    (state.location_type === "virtual" || state.location_type === "hybrid") &&
    !hasJoinUrl
  ) {
    issues.push({
      field: "join_url",
      message: `An https:// join_url is required for ${state.location_type} events`,
    });
  }

  return issues;
}

export const shiftInputSchema = z
  .object({
    starts_at: isoDatetimeSchema,
    ends_at: isoDatetimeSchema,
    capacity: capacitySchema.optional().default(null),
  })
  .superRefine((shift, ctx) => {
    if (Date.parse(shift.ends_at) <= Date.parse(shift.starts_at)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ends_at"],
        message: "Shift end time must be after start time",
      });
    }
  });

export const createEventSchema = z
  .object({
    title: z.string().trim().min(2, "Title must be at least 2 characters").max(160),
    description: z.string().max(10_000).optional().default(""),
    event_type: eventTypeSchema,
    location_type: locationTypeSchema,
    address_text: optionalTrimmedTextSchema.optional().default(null),
    address_public: z.boolean().optional().default(true),
    join_url: optionalHttpsUrlSchema.optional().default(null),
    visibility: eventVisibilitySchema.optional().default("public"),
    status: editableEventStatusSchema.optional().default("draft"),
    host_name: optionalTrimmedTextSchema.optional().default(null),
    shifts: z.array(shiftInputSchema).max(100).optional().default([]),
  })
  .superRefine((data, ctx) => {
    for (const issue of validateEventLocationState({
      location_type: data.location_type,
      address_text: data.address_text,
      join_url: data.join_url,
    })) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [issue.field],
        message: issue.message,
      });
    }

    if (data.status === "published" && data.shifts.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["shifts"],
        message: "Published events must include at least one shift",
      });
    }
  });

/**
 * Partial PATCH schema. Callers MUST merge with existing DB event + join_url
 * and run validateEventLocationState() on the merged post-update state.
 */
export const patchEventSchema = z
  .object({
    title: z.string().trim().min(2, "Title must be at least 2 characters").max(160).optional(),
    description: z.string().max(10_000).optional(),
    event_type: eventTypeSchema.optional(),
    location_type: locationTypeSchema.optional(),
    address_text: optionalTrimmedTextSchema.optional(),
    address_public: z.boolean().optional(),
    join_url: optionalHttpsUrlSchema.optional(),
    visibility: eventVisibilitySchema.optional(),
    status: editableEventStatusSchema.optional(),
    host_name: optionalTrimmedTextSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });

export const createShiftSchema = shiftInputSchema;

export const patchShiftSchema = z
  .object({
    starts_at: isoDatetimeSchema.optional(),
    ends_at: isoDatetimeSchema.optional(),
    capacity: capacitySchema.optional(),
  })
  .refine(
    (data) =>
      data.starts_at !== undefined ||
      data.ends_at !== undefined ||
      data.capacity !== undefined,
    { message: "Provide starts_at, ends_at, or capacity to update" },
  );

export const duplicateEventSchema = z.object({
  day_offset: z
    .number()
    .int("Day offset must be a whole number")
    .min(-365, "Day offset must be between -365 and 365")
    .max(365, "Day offset must be between -365 and 365"),
});
