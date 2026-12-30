import { z } from "zod";

export const CALL_MODES = ["volunteer_recruitment", "call_time"] as const;
export type CallMode = (typeof CALL_MODES)[number];

export const CALL_SCRIPT_STATUSES = ["active", "archived"] as const;
export type CallScriptStatus = (typeof CALL_SCRIPT_STATUSES)[number];

export const CALL_SESSION_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
] as const;
export type CallSessionStatus = (typeof CALL_SESSION_STATUSES)[number];

export const CALL_DISPOSITIONS = [
  "answered_positive",
  "answered_neutral",
  "answered_declined",
  "left_voicemail",
  "no_answer",
  "callback",
  "wrong_number",
  "do_not_call",
] as const;
export type CallDisposition = (typeof CALL_DISPOSITIONS)[number];

export const DEBRIEF_TURNOUT_VIBES = ["strong", "steady", "tough"] as const;
export type DebriefTurnoutVibe = (typeof DEBRIEF_TURNOUT_VIBES)[number];

export const DEBRIEF_ISSUE_TAGS = [
  "economy_cost_of_living",
  "housing",
  "education_schools",
  "healthcare",
  "taxes",
  "public_safety",
  "transit_infrastructure",
  "environment_climate",
  "voting_rights",
  "local_services",
  "other",
] as const;
export type DebriefIssueTag = (typeof DEBRIEF_ISSUE_TAGS)[number];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const optionalIsoCalendarDateSchema = z
  .string()
  .regex(ISO_DATE_RE, "Date must be in YYYY-MM-DD format")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m! - 1 &&
      dt.getUTCDate() === d
    );
  }, "Date must be a valid calendar date");

export const listCallScriptsQuerySchema = z.object({
  script_type: z.enum(CALL_MODES).optional(),
  status: z.enum(["active", "archived", "all"]).optional().default("active"),
});

export const createCallScriptSchema = z
  .object({
    script_type: z.enum(CALL_MODES),
    title: z
      .string()
      .trim()
      .min(1, "Script title is required")
      .max(120, "Script title must be at most 120 characters"),
    body: z
      .string()
      .max(8000, "Script body must be at most 8000 characters")
      .refine((v) => v.trim().length >= 1, "Script body is required"),
  })
  .strict();

export const updateCallScriptSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Script title is required")
      .max(120, "Script title must be at most 120 characters")
      .optional(),
    body: z
      .string()
      .max(8000, "Script body must be at most 8000 characters")
      .refine((v) => v.trim().length >= 1, "Script body is required")
      .optional(),
    status: z.enum(CALL_SCRIPT_STATUSES).optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.title !== undefined ||
      val.body !== undefined ||
      val.status !== undefined,
    { message: "At least one field must be provided" },
  );

export const listCallSessionsQuerySchema = z.object({
  session_type: z.enum(CALL_MODES).optional(),
  status: z
    .enum(["draft", "active", "paused", "completed", "all"])
    .optional(),
});

export const createCallSessionSchema = z
  .object({
    session_type: z.enum(CALL_MODES),
    title: z
      .string()
      .trim()
      .min(1, "Session title is required")
      .max(140, "Session title must be at most 140 characters"),
    script_id: z.string().uuid("Invalid script_id").nullable().optional(),
    source_segment_id: z
      .string()
      .uuid("Invalid source_segment_id")
      .nullable()
      .optional(),
    target_event_id: z
      .string()
      .uuid("Invalid target_event_id")
      .nullable()
      .optional(),
    max_attempts: z
      .number()
      .int("max_attempts must be an integer")
      .min(1, "max_attempts must be at least 1")
      .max(10, "max_attempts must be at most 10")
      .optional()
      .default(3),
    client_request_id: z
      .string()
      .trim()
      .min(8, "Request ID is too short")
      .max(128, "Request ID is too long")
      .optional(),
    enqueue_on_create: z.boolean().optional().default(false),
    max_queue_size: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .default(1000),
    person_ids: z.array(z.string().uuid()).max(1000).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.session_type === "call_time" &&
      val.target_event_id !== undefined &&
      val.target_event_id !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["target_event_id"],
        message: "target_event_id is only allowed for volunteer_recruitment sessions",
      });
    }
  });

export const updateCallSessionSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Session title is required")
      .max(140, "Session title must be at most 140 characters")
      .optional(),
    script_id: z.string().uuid("Invalid script_id").nullable().optional(),
    status: z.enum(CALL_SESSION_STATUSES).optional(),
    max_attempts: z
      .number()
      .int("max_attempts must be an integer")
      .min(1, "max_attempts must be at least 1")
      .max(10, "max_attempts must be at most 10")
      .optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.title !== undefined ||
      val.script_id !== undefined ||
      val.status !== undefined ||
      val.max_attempts !== undefined,
    { message: "At least one field must be provided" },
  );

export const populateCallSessionQueueSchema = z
  .object({
    segment_id: z.string().uuid("Invalid segment_id").nullable().optional(),
    person_ids: z
      .array(z.string().uuid("Invalid person_id"))
      .max(500, "At most 500 person_ids may be provided per request")
      .transform((ids) => [...new Set(ids)])
      .optional(),
    limit: z
      .number()
      .int("limit must be an integer")
      .min(1, "limit must be at least 1")
      .max(500, "limit must be at most 500")
      .optional()
      .default(500),
  })
  .strict()
  .refine(
    (val) =>
      (val.segment_id !== undefined && val.segment_id !== null) ||
      (val.person_ids !== undefined && val.person_ids.length > 0),
    {
      message: "Provide segment_id or at least one person_id",
    },
  );

export const recordCallResultSchema = z
  .object({
    queue_item_id: z.string().uuid("Invalid queue_item_id"),
    idempotency_key: z
      .string()
      .trim()
      .min(1, "idempotency_key is required")
      .max(128, "idempotency_key must be at most 128 characters"),
    disposition: z.enum(CALL_DISPOSITIONS),
    notes: z
      .string()
      .max(2000, "Notes must be at most 2000 characters")
      .optional()
      .default(""),
    callback_at: z
      .string()
      .datetime({ offset: true, message: "callback_at must be an ISO datetime" })
      .nullable()
      .optional(),
    pledge_amount_cents: z
      .number()
      .int("pledge_amount_cents must be an integer")
      .min(1, "pledge_amount_cents must be positive")
      .max(100_000_000, "pledge_amount_cents exceeds maximum")
      .nullable()
      .optional(),
    rsvp_shift_id: z
      .string()
      .uuid("Invalid rsvp_shift_id")
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.disposition === "callback" && !val.callback_at) {
      ctx.addIssue({
        code: "custom",
        path: ["callback_at"],
        message: "callback_at is required when disposition is callback",
      });
    }
    if (
      val.disposition !== "callback" &&
      val.callback_at !== undefined &&
      val.callback_at !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["callback_at"],
        message: "callback_at is only allowed when disposition is callback",
      });
    }
  });

const shiftDebriefBaseObject = z
  .object({
    debrief_date: optionalIsoCalendarDateSchema,
    turnout_vibe: z.enum(DEBRIEF_TURNOUT_VIBES),
    issue_tags: z
      .array(z.enum(DEBRIEF_ISSUE_TAGS))
      .transform((tags) => [...new Set(tags)])
      .refine((tags) => tags.length <= 6, "At most 6 issue_tags are allowed")
      .optional()
      .default([]),
    issue_notes: z
      .string()
      .max(1000, "issue_notes must be at most 1000 characters")
      .optional()
      .default(""),
    turf_blockers: z
      .string()
      .max(1000, "turf_blockers must be at most 1000 characters")
      .optional()
      .default(""),
    standout_volunteers: z
      .string()
      .max(1000, "standout_volunteers must be at most 1000 characters")
      .optional()
      .default(""),
    general_notes: z
      .string()
      .max(2000, "general_notes must be at most 2000 characters")
      .optional()
      .default(""),
    ward_precinct: z
      .string()
      .trim()
      .max(64, "ward_precinct must be at most 64 characters")
      .nullable()
      .optional(),
    field_log_id: z
      .string()
      .uuid("Invalid field_log_id")
      .nullable()
      .optional(),
    event_id: z.string().uuid("Invalid event_id").nullable().optional(),
    shift_id: z.string().uuid("Invalid shift_id").nullable().optional(),
  })
  .strict();

function refineShiftDebriefLinks(
  val: { event_id?: string | null; shift_id?: string | null },
  ctx: z.RefinementCtx,
) {
  if (
    val.shift_id !== undefined &&
    val.shift_id !== null &&
    (val.event_id === undefined || val.event_id === null)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["shift_id"],
      message: "shift_id requires event_id",
    });
  }
}

export const createShiftDebriefSchema = shiftDebriefBaseObject.superRefine(
  refineShiftDebriefLinks,
);

export const updateShiftDebriefSchema = shiftDebriefBaseObject.superRefine(
  refineShiftDebriefLinks,
);

export function mapCallingRpcError(error: {
  code?: string;
  message?: string;
}): { status: number; code: string; error: string } {
  const msg = error.message ?? "";

  switch (error.code) {
    case "P0001":
      if (msg.includes("lease_lost")) {
        return {
          status: 409,
          code: "lease_lost",
          error: "Call lease expired or was reassigned",
        };
      }
      if (msg.includes("dnc_suppressed")) {
        return {
          status: 409,
          code: "dnc_suppressed",
          error: "Supporter is marked do not contact or do not call",
        };
      }
      if (msg.includes("shift_full")) {
        return {
          status: 409,
          code: "shift_full",
          error: "Selected shift is full; your call lease has been preserved",
        };
      }
      return {
        status: 409,
        code: "conflict",
        error: msg || "Request conflicts with current calling state",
      };
    case "23505":
      if (msg.includes("idempotency_conflict")) {
        return {
          status: 409,
          code: "idempotency_conflict",
          error: "Idempotency key was already used with a different payload",
        };
      }
      return {
        status: 409,
        code: "conflict",
        error: msg || "Unique constraint conflict",
      };
    case "42501":
      return {
        status: 403,
        code: "forbidden",
        error: msg || "Insufficient privilege",
      };
    case "P0002":
      return {
        status: 404,
        code: "not_found",
        error: msg || "Record not found",
      };
    case "22023":
    case "23514":
    case "23503":
      return {
        status: 422,
        code: "validation_error",
        error: msg || "Invalid calling input",
      };
    default:
      return {
        status: 500,
        code: "internal_error",
        error: "Failed to process calling operation",
      };
  }
}
