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

export const SUPPORTER_PIPELINE_STAGES = [
  "prospect",
  "active",
  "leader",
  "inactive",
] as const;

export type SupporterPipelineStage = (typeof SUPPORTER_PIPELINE_STAGES)[number];

export const SUPPORTER_PREFERRED_CONTACT_METHODS = [
  "email",
  "phone",
  "sms",
  "any",
] as const;

export type SupporterPreferredContactMethod =
  (typeof SUPPORTER_PREFERRED_CONTACT_METHODS)[number];

export const EXTERNAL_ID_SYSTEMS = [
  "van",
  "actblue",
  "action_network",
  "ngp",
] as const;

export type ExternalIdSystem = (typeof EXTERNAL_ID_SYSTEMS)[number];

export const FINANCIAL_EXTERNAL_ID_SYSTEMS = new Set<ExternalIdSystem>([
  "actblue",
  "ngp",
]);

export const SEGMENT_CONTACTABLE_CHANNELS = [
  "any",
  "email",
  "phone",
] as const;

export type SegmentContactableChannel =
  (typeof SEGMENT_CONTACTABLE_CHANNELS)[number];

export const SUPPORTER_SORT_OPTIONS = [
  "last_engaged",
  "show_rate",
  "attended_count",
  "next_action_at",
] as const;

export type SupporterSortOption = (typeof SUPPORTER_SORT_OPTIONS)[number];

export const ENGAGEMENT_STAGES = [
  "new",
  "signed_up",
  "active",
  "core_leader",
  "lapsed",
] as const;

export type EngagementStage = (typeof ENGAGEMENT_STAGES)[number];

export const RSVP_FILTER_STATUSES = [
  "confirmed",
  "attended",
  "no_show",
  "cancelled",
] as const;

export type RsvpFilterStatus = (typeof RSVP_FILTER_STATUSES)[number];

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

const optionalTrimmedText = (maxLen: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .transform((value) => {
      if (value === null) return null;
      const trimmed = value.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((value) => value === null || value.length <= maxLen, {
      message: `${label} must be at most ${maxLen} characters`,
    })
    .optional();

const booleanQueryValueSchema = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    return value === "true" || value === "1";
  });

const booleanQueryParamSchema = booleanQueryValueSchema.optional();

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
  source_code: optionalTrimmedText(64, "source_code"),
  utm_source: optionalTrimmedText(100, "utm_source"),
  utm_medium: optionalTrimmedText(100, "utm_medium"),
  utm_campaign: optionalTrimmedText(100, "utm_campaign"),
  referrer_person_id: z
    .string()
    .uuid("Invalid referrer_person_id")
    .nullable()
    .optional(),
  ward_precinct: optionalTrimmedText(64, "ward_precinct"),
  preferred_language: optionalTrimmedText(32, "preferred_language"),
  skills: z.array(z.string()).optional(),
  availability: z.array(z.string()).optional(),
  interests: z.array(z.string()).optional(),
  owner_person_id: z
    .string()
    .uuid("Invalid owner_person_id")
    .nullable()
    .optional(),
  next_action_at: isoCalendarDateSchema.nullable().optional(),
  pipeline_stage: z.enum(SUPPORTER_PIPELINE_STAGES).optional(),
  do_not_call: z.boolean().optional(),
  do_not_contact: z.boolean().optional(),
  bad_email: z.boolean().optional(),
  bad_phone: z.boolean().optional(),
  preferred_contact_method: z
    .enum(SUPPORTER_PREFERRED_CONTACT_METHODS)
    .nullable()
    .optional(),
}).superRefine((val, ctx) => {
  for (const [key, max] of [
    ["skills", 20],
    ["availability", 14],
    ["interests", 20],
  ] as const) {
    const arr = val[key];
    if (arr !== undefined) {
      const check = normalizedSupporterTextArraySchema(max).safeParse(arr);
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: "custom",
            path: [key, ...issue.path],
            message: issue.message,
          });
        }
      }
    }
  }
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
  ward_precinct: optionalTrimmedText(64, "ward_precinct"),
  preferred_language: optionalTrimmedText(32, "preferred_language"),
  skills: z.array(z.string()).optional(),
  availability: z.array(z.string()).optional(),
  interests: z.array(z.string()).optional(),
  owner_person_id: z
    .string()
    .uuid("Invalid owner_person_id")
    .nullable()
    .optional(),
  next_action_at: isoCalendarDateSchema.nullable().optional(),
  pipeline_stage: z.enum(SUPPORTER_PIPELINE_STAGES).optional(),
  do_not_call: z.boolean().optional(),
  do_not_contact: z.boolean().optional(),
  bad_email: z.boolean().optional(),
  bad_phone: z.boolean().optional(),
  preferred_contact_method: z
    .enum(SUPPORTER_PREFERRED_CONTACT_METHODS)
    .nullable()
    .optional(),
}).superRefine((val, ctx) => {
  for (const [key, max] of [
    ["skills", 20],
    ["availability", 14],
    ["interests", 20],
  ] as const) {
    const arr = val[key];
    if (arr !== undefined) {
      const check = normalizedSupporterTextArraySchema(max).safeParse(arr);
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: "custom",
            path: [key, ...issue.path],
            message: issue.message,
          });
        }
      }
    }
  }
});

const amountCentsSchema = z
  .number()
  .int("Amount must be a whole number of cents")
  .min(1, "Amount must be greater than zero")
  .max(100_000_000, "Amount exceeds maximum allowed value")
  .nullable()
  .default(null);

const optionalFulfilledOnSchema = isoCalendarDateSchema.nullable().default(null);

export const createSupporterActivitySchema = z
  .object({
    activity_type: z.enum(SUPPORTER_ACTIVITY_TYPES),
    status: z.enum(SUPPORTER_ACTIVITY_STATUSES).optional().default("completed"),
    occurred_on: isoCalendarDateSchema,
    fulfilled_on: optionalFulfilledOnSchema,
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
    due_at: z
      .string()
      .trim()
      .refine((v) => Number.isFinite(Date.parse(v)), {
        message: "Due date must be a valid date",
      })
      .nullable()
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.activity_type === "donation_pledge" && val.amount_cents === null) {
      ctx.addIssue({
        code: "custom",
        path: ["amount_cents"],
        message: "Donation pledges require an amount",
      });
    }
    if (val.activity_type !== "donation_pledge" && val.amount_cents !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["amount_cents"],
        message: "Only donation pledges may include an amount",
      });
    }
    if (val.fulfilled_on !== null) {
      if (val.activity_type !== "donation_pledge") {
        ctx.addIssue({
          code: "custom",
          path: ["fulfilled_on"],
          message: "Only donation pledges may include fulfilled_on",
        });
      } else if (val.status !== "completed") {
        ctx.addIssue({
          code: "custom",
          path: ["fulfilled_on"],
          message: "fulfilled_on may only be set on completed donation pledges",
        });
      }
    }
  });

export const updateSupporterActivitySchema = z
  .object({
    activity_type: z.enum(SUPPORTER_ACTIVITY_TYPES).optional(),
    status: z.enum(SUPPORTER_ACTIVITY_STATUSES),
    occurred_on: isoCalendarDateSchema,
    fulfilled_on: optionalFulfilledOnSchema,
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
          code: "custom",
          path: ["amount_cents"],
          message: "Donation pledges require an amount",
        });
      }
      if (
        val.activity_type !== "donation_pledge" &&
        val.amount_cents !== null
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["amount_cents"],
          message: "Only donation pledges may include an amount",
        });
      }
      if (val.fulfilled_on !== null && val.activity_type !== "donation_pledge") {
        ctx.addIssue({
          code: "custom",
          path: ["fulfilled_on"],
          message: "Only donation pledges may include fulfilled_on",
        });
      }
    }
    if (val.fulfilled_on !== null && val.status !== "completed") {
      ctx.addIssue({
        code: "custom",
        path: ["fulfilled_on"],
        message: "fulfilled_on may only be set on completed donation pledges",
      });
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

export function validateActivityFulfilledOnForOrgToday(
  activityType: SupporterActivityType,
  status: SupporterActivityStatus,
  fulfilledOn: string | null,
  orgToday: string,
): { ok: true } | { ok: false; message: string } {
  if (fulfilledOn === null) {
    return { ok: true };
  }
  if (activityType !== "donation_pledge") {
    return {
      ok: false,
      message: "Only donation pledges may include fulfilled_on",
    };
  }
  if (status !== "completed") {
    return {
      ok: false,
      message: "fulfilled_on may only be set on completed donation pledges",
    };
  }
  if (fulfilledOn > orgToday) {
    return {
      ok: false,
      message: "fulfilled_on cannot be in the future",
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
    .union([z.string(), z.null()])
    .transform((value) => {
      if (value === null) {
        return null;
      }
      const trimmed = value.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((value) => value === null || value.length <= 120, {
      message: "Search query must be at most 120 characters",
    })
    .default(null),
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
  segment_id: z
    .string()
    .uuid("Invalid segment_id")
    .optional(),
  include_dnc: booleanQueryValueSchema.default(false),
  sort_by: z.enum(SUPPORTER_SORT_OPTIONS).optional().default("last_engaged"),
  tag_ids: z
    .array(z.string().uuid("Invalid tag_id"))
    .max(10, "At most 10 tags may be filtered at once")
    .optional(),
  source_code: z.string().trim().max(64).optional(),
  pipeline_stage: z.enum(SUPPORTER_PIPELINE_STAGES).optional(),
  owner_person_id: z.string().uuid("Invalid owner_person_id").optional(),
  ward_precinct: z.string().trim().max(64).optional(),
  preferred_language: z.string().trim().max(32).optional(),
  skill: z.string().trim().toLowerCase().min(1).max(40).optional(),
  availability: z.string().trim().toLowerCase().min(1).max(40).optional(),
  interest: z.string().trim().toLowerCase().min(1).max(40).optional(),
  min_show_rate: z.coerce
    .number()
    .min(0, "min_show_rate must be between 0 and 1")
    .max(1, "min_show_rate must be between 0 and 1")
    .optional(),
  repeat_only: booleanQueryParamSchema,
  contactable_channel: z.enum(SEGMENT_CONTACTABLE_CHANNELS).optional(),
  created_within_days: z.coerce.number().int().min(1).max(365).optional(),
  rsvp_status: z.enum(RSVP_FILTER_STATUSES).optional(),
  attended_min: z.coerce.number().int().min(1).max(1000).optional(),
  followup_due_within_days: z.coerce.number().int().min(0).max(365).optional(),
  engagement_stage: z.enum(ENGAGEMENT_STAGES).optional(),
});

export const supporterAccessRequestSchema = z.object({
  email: emailSchema,
  turnstile_token: z
    .string()
    .trim()
    .min(1, "Please complete the human verification check"),
});

// ---------------------------------------------------------------------------
// Batch C1.5 — Structured fields, tags, segments, external IDs, attribution
// ---------------------------------------------------------------------------

const TAG_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TAG_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export function normalizedSupporterTextArraySchema(maxLen: number) {
  return z
    .array(z.string())
    .superRefine((values, ctx) => {
      const seen = new Set<string>();
      for (let i = 0; i < values.length; i += 1) {
        const normalized = values[i]!.trim().toLowerCase();
        if (normalized.length < 1 || normalized.length > 40) {
          ctx.addIssue({
            code: "custom",
            path: [i],
            message: "Each entry must be between 1 and 40 characters",
          });
        } else {
          seen.add(normalized);
        }
      }
      if (seen.size > maxLen) {
        ctx.addIssue({
          code: "custom",
          message: `Too many entries (max ${maxLen})`,
        });
      }
    })
    .transform((values) => {
      const result: string[] = [];
      const seen = new Set<string>();
      for (const value of values) {
        const normalized = value.trim().toLowerCase();
        if (normalized.length >= 1 && !seen.has(normalized)) {
          seen.add(normalized);
          result.push(normalized);
        }
      }
      return result;
    });
}

export const supporterSkillsSchema = normalizedSupporterTextArraySchema(20);
export const supporterAvailabilitySchema =
  normalizedSupporterTextArraySchema(14);
export const supporterInterestsSchema = normalizedSupporterTextArraySchema(20);

export function slugifyTagName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export const createSupporterTagSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Tag name is required")
      .max(40, "Tag name must be at most 40 characters"),
    slug: z.string().trim().optional(),
    color: z
      .string()
      .trim()
      .regex(TAG_COLOR_REGEX, "Color must be a 6-digit hex code (e.g. #5B3E8C)")
      .optional()
      .default("#5B3E8C")
      .transform((value) => value.toUpperCase()),
  })
  .superRefine((val, ctx) => {
    const resolvedSlug =
      val.slug === undefined || val.slug === ""
        ? slugifyTagName(val.name)
        : val.slug.toLowerCase();
    if (
      !resolvedSlug ||
      resolvedSlug.length > 48 ||
      !TAG_SLUG_REGEX.test(resolvedSlug)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["slug"],
        message:
          "Tag slug must be lowercase letters, numbers, and hyphens (max 48 chars)",
      });
    }
  })
  .transform((val) => ({
    name: val.name,
    slug:
      val.slug === undefined || val.slug === ""
        ? slugifyTagName(val.name)
        : val.slug.toLowerCase(),
    color: val.color,
  }));

export const setPersonTagsSchema = z.object({
  tag_ids: z
    .array(z.string().uuid("Invalid tag ID"))
    .transform((ids) => [...new Set(ids)])
    .refine((ids) => ids.length <= 20, {
      message: "At most 20 tags may be assigned to a supporter",
    }),
});

export const segmentFilterSpecSchema = z
  .object({
    tag_ids: z
      .array(z.string().uuid("Invalid tag ID"))
      .max(10, "Segments support at most 10 tags")
      .nullable()
      .optional(),
    activity_type: supporterFilterInputSchema.nullable().optional(),
    lapsed_days: z
      .number()
      .int("lapsed_days must be an integer")
      .min(7, "lapsed_days must be between 7 and 365")
      .max(365, "lapsed_days must be between 7 and 365")
      .nullable()
      .optional(),
    source_code: z
      .string()
      .trim()
      .max(64, "source_code must be at most 64 characters")
      .nullable()
      .optional(),
    pipeline_stage: z.enum(SUPPORTER_PIPELINE_STAGES).nullable().optional(),
    owner_person_id: z
      .string()
      .uuid("Invalid owner_person_id")
      .nullable()
      .optional(),
    ward_precinct: z
      .string()
      .trim()
      .max(64, "ward_precinct must be at most 64 characters")
      .nullable()
      .optional(),
    preferred_language: z
      .string()
      .trim()
      .max(32, "preferred_language must be at most 32 characters")
      .nullable()
      .optional(),
    skill: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, "skill must not be empty")
      .max(40, "skill must be at most 40 characters")
      .nullable()
      .optional(),
    availability: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, "availability must not be empty")
      .max(40, "availability must be at most 40 characters")
      .nullable()
      .optional(),
    interest: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, "interest must not be empty")
      .max(40, "interest must be at most 40 characters")
      .nullable()
      .optional(),
    min_show_rate: z
      .number()
      .min(0, "min_show_rate must be between 0 and 1")
      .max(1, "min_show_rate must be between 0 and 1")
      .nullable()
      .optional(),
    repeat_only: z.boolean().nullable().optional(),
    contactable_channel: z
      .enum(SEGMENT_CONTACTABLE_CHANNELS)
      .nullable()
      .optional(),
    created_within_days: z.number().int().min(1).max(365).nullable().optional(),
    rsvp_status: z.enum(RSVP_FILTER_STATUSES).nullable().optional(),
    attended_min: z.number().int().min(1).max(1000).nullable().optional(),
    followup_due_within_days: z.number().int().min(0).max(365).nullable().optional(),
    engagement_stage: z.enum(ENGAGEMENT_STAGES).nullable().optional(),
  })
  .strict();

export type SegmentFilterSpec = z.infer<typeof segmentFilterSpecSchema>;

export const createSavedSegmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Segment name is required")
      .max(80, "Segment name must be at most 80 characters"),
    description: z
      .string()
      .max(400, "Description must be at most 400 characters")
      .optional()
      .default(""),
    filter_spec: segmentFilterSpecSchema,
  })
  .strict();

export const updateSavedSegmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Segment name is required")
      .max(80, "Segment name must be at most 80 characters"),
    description: z
      .string()
      .max(400, "Description must be at most 400 characters")
      .optional()
      .default(""),
    filter_spec: segmentFilterSpecSchema,
  })
  .strict();

export const upsertExternalIdSchema = z.object({
  system: z.enum(EXTERNAL_ID_SYSTEMS),
  external_id: z
    .string()
    .trim()
    .min(1, "external_id is required")
    .max(64, "external_id must be at most 64 characters"),
});

export const deleteExternalIdSchema = z.object({
  system: z.enum(EXTERNAL_ID_SYSTEMS),
});

export const referralLinkPostSchema = z.object({
  rotate: z.boolean().optional().default(false),
});

export const updateSupporterAssignmentSchema = z.object({
  owner_person_id: z.string().uuid("Invalid owner_person_id").nullable(),
  next_action_at: isoCalendarDateSchema.nullable(),
  pipeline_stage: z.enum(SUPPORTER_PIPELINE_STAGES).optional(),
});

// ---------------------------------------------------------------------------
// Batch C3b — Follow-ups, touch logging, bulk actions, evergreen /join
// ---------------------------------------------------------------------------

export const followUpsQuerySchema = z.object({
  bucket: z
    .enum(["overdue", "today", "upcoming", "all"])
    .optional()
    .default("all"),
  owner: z.enum(["me", "unassigned", "all"]).optional().default("all"),
});

export const logTouchWithFollowUpSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(160, "Title must be at most 160 characters"),
    notes: z.string().max(2000, "Notes must be at most 2000 characters").optional().default(""),
    occurred_on: isoCalendarDateSchema.optional(),
    next_follow_up_at: z
      .string()
      .trim()
      .refine((v) => Number.isFinite(Date.parse(v)), {
        message: "Provide a valid follow-up timestamp",
      })
      .transform((v) => new Date(v).toISOString())
      .nullable()
      .optional(),
    next_follow_up_note: z
      .string()
      .max(500, "Follow-up note must be at most 500 characters")
      .nullable()
      .optional(),
    clear_follow_up: z.boolean().optional().default(false),
  })
  .strict();

export const bulkUpdateSupportersSchema = z
  .object({
    person_ids: z
      .array(z.string().uuid("Invalid supporter ID"))
      .transform((ids) => [...new Set(ids)])
      .refine((ids) => ids.length >= 1 && ids.length <= 500, {
        message: "Select between 1 and 500 supporters",
      }),
    action: z.enum(["add_tags", "remove_tags", "assign_owner", "set_follow_up"]),
    tag_ids: z
      .array(z.string().uuid("Invalid tag ID"))
      .transform((ids) => [...new Set(ids)])
      .refine((ids) => ids.length <= 20, {
        message: "Select at most 20 tags",
      })
      .optional(),
    owner_person_id: z.string().uuid("Invalid owner_person_id").nullable().optional(),
    next_follow_up_at: z
      .string()
      .trim()
      .refine((v) => Number.isFinite(Date.parse(v)), {
        message: "Provide a valid follow-up timestamp",
      })
      .transform((v) => new Date(v).toISOString())
      .nullable()
      .optional(),
    next_follow_up_note: z
      .string()
      .max(500, "Follow-up note must be at most 500 characters")
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      (data.action === "add_tags" || data.action === "remove_tags") &&
      (!data.tag_ids || data.tag_ids.length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["tag_ids"],
        message: "Select at least one tag for this bulk action",
      });
    }
  });

export const publicJoinSchema = z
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
    ward_precinct: optionalTrimmedText(64, "ward_precinct"),
    preferred_language: optionalTrimmedText(32, "preferred_language"),
    availability: normalizedSupporterTextArraySchema(14).optional(),
    interests: normalizedSupporterTextArraySchema(20).optional(),
    preferred_contact_method: z
      .enum(SUPPORTER_PREFERRED_CONTACT_METHODS)
      .nullable()
      .optional(),
    email_updates_opt_in: z.boolean().optional().default(false),
    turnstile_token: z
      .string()
      .trim()
      .max(4096, "Verification token is too long")
      .optional()
      .default(""),
    website: z.string().max(500).optional(),
    company: z.string().max(500).optional(),
    source_code: z.unknown().optional(),
    utm_source: z.unknown().optional(),
    utm_medium: z.unknown().optional(),
    utm_campaign: z.unknown().optional(),
    referral_code: z.unknown().optional(),
  })
  .strict();

export {
  sanitizePublicAttribution,
  type SanitizedPublicAttribution,
} from "@/lib/validation/rsvp";
