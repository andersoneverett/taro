import { z } from "zod";
import { optionalHttpsUrlSchema } from "@/lib/validation/org";

export const ACCESSIBILITY_FLAGS = [
  "wheelchair_accessible",
  "transit_accessible",
  "parking_available",
  "asl_interpretation",
  "childcare_available",
  "spanish_bilingual",
] as const;

export type AccessibilityFlag = (typeof ACCESSIBILITY_FLAGS)[number];

export const ACCESSIBILITY_FLAG_LABELS: Record<AccessibilityFlag, string> = {
  wheelchair_accessible: "Wheelchair accessible",
  transit_accessible: "Near public transit",
  parking_available: "Parking available",
  asl_interpretation: "ASL interpretation",
  childcare_available: "Childcare available",
  spanish_bilingual: "Spanish bilingual",
};

export const accessibilityFlagsSchema = z
  .array(z.enum(ACCESSIBILITY_FLAGS))
  .max(12)
  .transform((flags) => [...new Set(flags)]);

export const eventTagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Tags cannot be empty")
      .max(32, "Each tag must be 32 characters or fewer"),
  )
  .max(10, "You can add up to 10 tags per event")
  .transform((tags) => [
    ...new Set(tags.map((t) => t.toLowerCase().replace(/\s+/g, "-"))),
  ]);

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
        code: "custom",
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
        code: "custom",
        path: [issue.field],
        message: issue.message,
      });
    }

    if (data.status === "published" && data.shifts.length === 0) {
      ctx.addIssue({
        code: "custom",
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
    accessibility_flags: accessibilityFlagsSchema.optional(),
    accessibility_note: z
      .union([z.string().max(500, "Accessibility note must be 500 characters or fewer"), z.null()])
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        const trimmed = val.trim();
        return trimmed === "" ? null : trimmed;
      }),
    event_tags: eventTagsSchema.optional(),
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
    waitlist_enabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.starts_at !== undefined ||
      data.ends_at !== undefined ||
      data.capacity !== undefined ||
      data.waitlist_enabled !== undefined,
    {
      message:
        "Provide starts_at, ends_at, capacity, or waitlist_enabled to update",
    },
  );

export const duplicateEventSchema = z.object({
  day_offset: z
    .number()
    .int("Day offset must be a whole number")
    .min(-365, "Day offset must be between -365 and 365")
    .max(365, "Day offset must be between -365 and 365"),
});

const seriesShiftTemplateItemSchema = z
  .object({
    offset_minutes: z.number().int().min(0).max(720).optional().default(0),
    duration_minutes: z.number().int().min(15).max(720),
    capacity: capacitySchema.optional().default(null),
    waitlist_enabled: z.boolean().optional().default(false),
  })
  .strict();

export const createEventSeriesSchema = z
  .object({
    client_request_id: z
      .string()
      .trim()
      .min(8, "Request ID must be at least 8 characters")
      .max(128, "Request ID is too long")
      .optional(),
    title: z
      .string()
      .trim()
      .min(2, "Title must be at least 2 characters")
      .max(160),
    description: z.string().max(10_000).optional().default(""),
    event_type: eventTypeSchema,
    location_type: locationTypeSchema,
    address_text: optionalTrimmedTextSchema.optional().default(null),
    address_public: z.boolean().optional().default(true),
    join_url: optionalHttpsUrlSchema.optional().default(null),
    dial_in: optionalTrimmedTextSchema.optional().default(null),
    access_notes: optionalTrimmedTextSchema.optional().default(null),
    visibility: eventVisibilitySchema.optional().default("public"),
    status: editableEventStatusSchema.optional().default("published"),
    host_name: optionalTrimmedTextSchema.optional().default(null),
    recurrence_rule: z.enum(["weekly", "biweekly", "monthly"]),
    occurrence_count: z.number().int().min(2).max(26),
    anchor_local_date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format for the start date"),
    local_start_time: z
      .string()
      .trim()
      .regex(
        /^\d{2}:\d{2}(?::\d{2})?$/,
        "Use HH:MM or HH:MM:SS format for the start time",
      ),
    duration_minutes: z.number().int().min(15).max(720),
    timezone: z.string().trim().min(1, "Timezone is required").max(80),
    shift_template: z
      .array(seriesShiftTemplateItemSchema)
      .min(1)
      .max(10)
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    for (const issue of validateEventLocationState({
      location_type: data.location_type,
      address_text: data.address_text,
      join_url: data.join_url,
    })) {
      ctx.addIssue({
        code: "custom",
        path: [issue.field],
        message: issue.message,
      });
    }
  });

export const updateEventSeriesSchema = z
  .object({
    scope: z.literal("future_unstarted").optional().default("future_unstarted"),
    include_detached: z.boolean().optional().default(false),
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().max(10_000).optional(),
    time_delta_minutes: z.number().int().min(-720).max(720).optional(),
    capacity: z.number().int().positive().max(100_000).optional(),
    waitlist_enabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.time_delta_minutes !== undefined ||
      data.capacity !== undefined ||
      data.waitlist_enabled !== undefined,
    { message: "Provide at least one series change to apply" },
  );

export const cancelEventSeriesSchema = z
  .object({
    include_detached: z.boolean().optional().default(false),
  })
  .strict();
