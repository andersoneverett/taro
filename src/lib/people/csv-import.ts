import type { NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { logger } from "@/lib/logger";
import {
  EXTERNAL_ID_SYSTEMS,
  SUPPORTER_PREFERRED_CONTACT_METHODS,
  type ExternalIdSystem,
} from "@/lib/validation/supporters";

export const MAX_IMPORT_CSV_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_ROW_ERRORS = 100;
export const MAX_IMPORT_TAGS = 20;

export const IMPORT_CONFLICT_MODES = [
  "merge_fill_blanks",
  "merge_overwrite_profile",
  "skip_existing",
] as const;

export type ImportConflictMode = (typeof IMPORT_CONFLICT_MODES)[number];

export const IMPORT_TARGET_COLUMNS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "external_system",
  "external_id",
  "ward_precinct",
  "preferred_language",
  "skills",
  "availability",
  "interests",
  "preferred_contact_method",
  "source_code",
  "do_not_contact",
  "do_not_call",
  "reminders_opt_out",
  "broadcast_opt_out",
  "bad_email",
  "notes",
] as const;

export type ImportTargetColumn = (typeof IMPORT_TARGET_COLUMNS)[number];

export const IMPORT_ROW_ERROR_CODES = [
  "invalid_email",
  "invalid_phone",
  "missing_name",
  "invalid_contact_method",
  "invalid_external_system",
  "forbidden_financial_id",
  "identity_conflict",
  "external_id_conflict",
  "tag_limit_exceeded",
  "constraint_violation",
] as const;

export type ImportRowErrorCode = (typeof IMPORT_ROW_ERROR_CODES)[number];

export const MERGE_SCALAR_OVERRIDE_KEYS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "preferred_language",
  "ward_precinct",
  "preferred_contact_method",
  "source_code",
  "owner_person_id",
] as const;

export type MergeScalarOverrideKey =
  (typeof MERGE_SCALAR_OVERRIDE_KEYS)[number];

export type MergeOverrideChoice = "primary" | "secondary";

export interface ImportRowError {
  row: number;
  field: string;
  code: ImportRowErrorCode;
}

export interface NormalizedImportRow {
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  ward_precinct: string | null;
  preferred_language: string | null;
  skills: string[];
  availability: string[];
  interests: string[];
  preferred_contact_method: string | null;
  source_code: string | null;
  external_system: string | null;
  external_id: string | null;
  do_not_contact: boolean;
  do_not_call: boolean;
  reminders_opt_out: boolean;
  broadcast_opt_out: boolean;
  bad_email?: boolean;
  notes: string | null;
}

export interface ImportValidationIssueMeta {
  phoneInvalid: boolean;
  skillsInvalid: boolean;
  availabilityInvalid: boolean;
  interestsInvalid: boolean;
  rawRowInvalid: boolean;
}

export interface NormalizedImportRowWithMeta {
  row: NormalizedImportRow;
  meta: ImportValidationIssueMeta;
}

export interface ParseFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

const BINARY_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;
const SINGLE_LINE_CTRL_RE = /[\x00-\x1F\x7F]/g;
const NOTES_CTRL_RE = /[\x00\r\t]/g;
const PHONE_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const PHONE_INJECTION_RE = /[;,#*?/\\]/;
const PHONE_FORMATTING_RE = /[\s().-]+/g;
const TEN_DIGITS_RE = /^[0-9]{10}$/;
const ELEVEN_US_DIGITS_RE = /^1[0-9]{10}$/;
const E164_RE = /^\+[1-9][0-9]{6,14}$/;
const FILENAME_FORBIDDEN_RE = /[\r\n/\\]/;
const TRUTHY_FLAG_VALUES = new Set(["true", "1", "yes", "y"]);
const TARGET_COLUMN_SET = new Set<string>(IMPORT_TARGET_COLUMNS);
const EXTERNAL_SYSTEM_SET = new Set<string>(EXTERNAL_ID_SYSTEMS);

const HEADER_ALIASES: Readonly<Record<string, ImportTargetColumn>> = {
  first_name: "first_name",
  firstname: "first_name",
  "first name": "first_name",
  last_name: "last_name",
  lastname: "last_name",
  "last name": "last_name",
  email: "email",
  "email address": "email",
  email_address: "email",
  phone: "phone",
  phone_number: "phone",
  "phone number": "phone",
  mobile: "phone",
  mobile_number: "phone",
  "mobile number": "phone",
  external_system: "external_system",
  "external system": "external_system",
  external_id: "external_id",
  "external id": "external_id",
  ward_precinct: "ward_precinct",
  "ward precinct": "ward_precinct",
  ward: "ward_precinct",
  precinct: "ward_precinct",
  preferred_language: "preferred_language",
  "preferred language": "preferred_language",
  language: "preferred_language",
  skills: "skills",
  availability: "availability",
  interests: "interests",
  preferred_contact_method: "preferred_contact_method",
  "preferred contact method": "preferred_contact_method",
  contact_method: "preferred_contact_method",
  source_code: "source_code",
  "source code": "source_code",
  source: "source_code",
  do_not_contact: "do_not_contact",
  "do not contact": "do_not_contact",
  dnc: "do_not_contact",
  do_not_call: "do_not_call",
  "do not call": "do_not_call",
  reminders_opt_out: "reminders_opt_out",
  "reminders opt out": "reminders_opt_out",
  broadcast_opt_out: "broadcast_opt_out",
  "broadcast opt out": "broadcast_opt_out",
  notes: "notes",
  note: "notes",
};

/**
 * Validates raw uploaded bytes against the 2 MiB cap, strict UTF-8 decoding,
 * and binary/control byte rejection, and strips a leading UTF-8 BOM if present.
 */
export function decodeAndValidateCsvBytes(
  bytes: Uint8Array,
): { ok: true; text: string } | ParseFailure {
  if (bytes.byteLength > MAX_IMPORT_CSV_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "file_too_large",
      error: "CSV files must be 2 MiB or smaller.",
    };
  }

  let decoded: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    decoded = decoder.decode(bytes);
  } catch {
    return {
      ok: false,
      status: 400,
      code: "invalid_encoding",
      error: "The uploaded file must be valid UTF-8 text.",
    };
  }

  const withoutBom = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;

  if (BINARY_CONTROL_RE.test(withoutBom)) {
    return {
      ok: false,
      status: 400,
      code: "binary_file",
      error: "Binary files cannot be imported. Please upload a UTF-8 CSV file.",
    };
  }

  return { ok: true, text: withoutBom };
}

/**
 * RFC 4180 compliant CSV parser supporting:
 * - UTF-8 BOM stripping
 * - Quoted commas and embedded CRLF/LF newlines inside quotes
 * - Escaped double quotes ("")
 * - CRLF, LF, and CR line endings
 * - Trailing blank-row trimming
 * - Empty header rejection (400 malformed_csv)
 * - Header-only CSV (returns records: [])
 * - 2 MiB byte cap (413) & 2,000 data-row cap (400)
 * Never echoes raw cell values in error messages.
 */
export function parseCsvRfc4180(
  csvText: string,
):
  | { ok: true; headers: string[]; records: Array<Record<string, string>> }
  | ParseFailure {
  if (Buffer.byteLength(csvText, "utf8") > MAX_IMPORT_CSV_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "file_too_large",
      error: "CSV files must be 2 MiB or smaller.",
    };
  }

  const text = csvText.startsWith("\uFEFF") ? csvText.slice(1) : csvText;

  if (BINARY_CONTROL_RE.test(text)) {
    return {
      ok: false,
      status: 400,
      code: "binary_file",
      error: "Binary files cannot be imported. Please upload a UTF-8 CSV file.",
    };
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let fieldStarted = false;
  let justClosedQuote = false;

  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && currentField.length === 0) {
        inQuotes = true;
        fieldStarted = true;
        justClosedQuote = false;
      } else {
        return {
          ok: false,
          status: 400,
          code: "malformed_csv",
          error:
            "The CSV file could not be parsed. Check for unclosed quotation marks and try again.",
        };
      }
      continue;
    }

    if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      fieldStarted = false;
      justClosedQuote = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < len && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      fieldStarted = false;
      justClosedQuote = false;
      continue;
    }

    if (justClosedQuote) {
      return {
        ok: false,
        status: 400,
        code: "malformed_csv",
        error:
          "The CSV file could not be parsed. Check for unclosed quotation marks and try again.",
      };
    }

    fieldStarted = true;
    currentField += ch;
  }

  if (inQuotes) {
    return {
      ok: false,
      status: 400,
      code: "malformed_csv",
      error:
        "The CSV file could not be parsed. Check for unclosed quotation marks and try again.",
    };
  }

  if (currentField.length > 0 || currentRow.length > 0 || fieldStarted) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  // Trim trailing completely blank rows (e.g. trailing newline(s))
  while (
    rows.length > 0 &&
    rows[rows.length - 1]!.every((cell) => cell.trim() === "")
  ) {
    rows.pop();
  }

  if (
    rows.length === 0 ||
    rows[0]!.every((cell) => cell.trim() === "")
  ) {
    return {
      ok: false,
      status: 400,
      code: "malformed_csv",
      error: "The CSV file is empty. Include a header row and at least one column.",
    };
  }

  const headers = rows[0]!.map((h) => h.trim());
  const dataRows = rows.slice(1).filter((row) =>
    row.some((cell) => cell.trim() !== ""),
  );

  if (dataRows.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      status: 400,
      code: "row_limit_exceeded",
      error:
        "Imports are limited to 2,000 rows per file. Please split larger lists into multiple files.",
    };
  }

  const records = dataRows.map((row) => {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c]!;
      if (!header) continue;
      rec[header] = row[c] ?? "";
    }
    return rec;
  });

  return { ok: true, headers, records };
}

/**
 * Normalizes a phone input into E.164 (`+[1-9]\d{6,14}`).
 * - Blank/null/undefined returns `{ ok: true, value: null }`.
 * - Non-empty unparseable/injected values return `{ ok: false, code: "invalid_phone" }`.
 */
export function normalizePhoneToE164(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false; code: "invalid_phone" } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_phone" };
  }
  if (PHONE_CONTROL_RE.test(raw) || PHONE_INJECTION_RE.test(raw)) {
    return { ok: false, code: "invalid_phone" };
  }

  let trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  // Strip optional single leading apostrophe used as spreadsheet formula escape
  if (trimmed.startsWith("'") && /^'[+0-9]/.test(trimmed)) {
    trimmed = trimmed.slice(1).trim();
  }

  const stripped = trimmed.replace(PHONE_FORMATTING_RE, "");
  let candidate = stripped;
  if (TEN_DIGITS_RE.test(stripped)) {
    candidate = `+1${stripped}`;
  } else if (ELEVEN_US_DIGITS_RE.test(stripped)) {
    candidate = `+${stripped}`;
  }

  if (!E164_RE.test(candidate)) {
    return { ok: false, code: "invalid_phone" };
  }

  return { ok: true, value: candidate };
}

export function parseImportOptOutFlag(raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (typeof raw === "number") {
    return raw === 1;
  }
  if (typeof raw === "string") {
    return TRUTHY_FLAG_VALUES.has(raw.trim().toLowerCase());
  }
  return false;
}

export function splitImportTextArray(
  raw: unknown,
  maxItems: number,
): { items: string[]; invalid: boolean } {
  if (raw === null || raw === undefined || raw === "") {
    return { items: [], invalid: false };
  }

  let rawParts: string[];
  if (Array.isArray(raw)) {
    if (!raw.every((entry) => typeof entry === "string")) {
      return { items: [], invalid: true };
    }
    rawParts = raw;
  } else if (typeof raw === "string") {
    rawParts = raw.split(/[;|]/);
  } else {
    return { items: [], invalid: true };
  }

  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of rawParts) {
    const cleaned = part.replace(SINGLE_LINE_CTRL_RE, "").trim().toLowerCase();
    if (!cleaned) continue;
    if (cleaned.length > 40) {
      return { items: [], invalid: true };
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      items.push(cleaned);
    }
  }

  if (items.length > maxItems) {
    return { items: [], invalid: true };
  }

  return { items, invalid: false };
}

function cleanSingleLine(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(SINGLE_LINE_CTRL_RE, "").trim();
  return cleaned === "" ? null : cleaned;
}

function cleanNotes(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/\r\n/g, "\n").replace(NOTES_CTRL_RE, "").trim();
  return normalized === "" ? null : normalized;
}

export function normalizeImportRow(rawRow: unknown): NormalizedImportRowWithMeta {
  if (typeof rawRow !== "object" || rawRow === null || Array.isArray(rawRow)) {
    return {
      row: {
        email: "",
        first_name: null,
        last_name: null,
        phone: null,
        ward_precinct: null,
        preferred_language: null,
        skills: [],
        availability: [],
        interests: [],
        preferred_contact_method: null,
        source_code: null,
        external_system: null,
        external_id: null,
        do_not_contact: false,
        do_not_call: false,
        reminders_opt_out: false,
        broadcast_opt_out: false,
        notes: null,
      },
      meta: {
        phoneInvalid: false,
        skillsInvalid: false,
        availabilityInvalid: false,
        interestsInvalid: false,
        rawRowInvalid: true,
      },
    };
  }

  const r = rawRow as Record<string, unknown>;
  const rawEmail = typeof r.email === "string" ? r.email.trim().toLowerCase() : "";

  const phoneResult =
    r.phone === undefined || r.phone === null
      ? { ok: true as const, value: null }
      : typeof r.phone === "string"
        ? normalizePhoneToE164(r.phone)
        : { ok: false as const, code: "invalid_phone" as const };

  const skillsRes = splitImportTextArray(r.skills, 20);
  const availRes = splitImportTextArray(r.availability, 14);
  const interestsRes = splitImportTextArray(r.interests, 20);

  const rawPcm = cleanSingleLine(r.preferred_contact_method);
  const rawAnId = cleanSingleLine(r.can2_user_id) ?? cleanSingleLine(r.uuid);
  const rawExtSys = cleanSingleLine(r.external_system);
  const rawExtId = cleanSingleLine(r.external_id);
  const resolvedExtSys = rawExtSys
    ? rawExtSys.toLowerCase()
    : rawAnId
      ? "action_network"
      : null;
  const resolvedExtId = rawExtId ?? rawAnId;

  const rawEmailStatus = cleanSingleLine(r.email_status)?.toLowerCase() ?? null;
  const statusOptOut = rawEmailStatus === "unsubscribed";
  const statusBounced = rawEmailStatus === "bounced";
  const badEmail =
    parseImportOptOutFlag(r.bad_email) || statusBounced;

  return {
    row: {
      email: rawEmail,
      first_name: cleanSingleLine(r.first_name),
      last_name: cleanSingleLine(r.last_name),
      // Preserve a sentinel non-E.164 string on invalid phones so SQL records invalid_phone
      // without forwarding raw user PII into the database RPC payload.
      phone: phoneResult.ok ? phoneResult.value : "invalid",
      ward_precinct: cleanSingleLine(r.ward_precinct),
      preferred_language: cleanSingleLine(r.preferred_language),
      skills: skillsRes.invalid ? [] : skillsRes.items,
      availability: availRes.invalid ? [] : availRes.items,
      interests: interestsRes.invalid ? [] : interestsRes.items,
      preferred_contact_method: rawPcm ? rawPcm.toLowerCase() : null,
      source_code: cleanSingleLine(r.source_code),
      external_system: resolvedExtSys,
      external_id: resolvedExtId,
      do_not_contact: parseImportOptOutFlag(r.do_not_contact),
      do_not_call: parseImportOptOutFlag(r.do_not_call),
      reminders_opt_out: parseImportOptOutFlag(r.reminders_opt_out),
      broadcast_opt_out:
        parseImportOptOutFlag(r.broadcast_opt_out) || statusOptOut,
      ...(badEmail ? { bad_email: true } : {}),
      notes: cleanNotes(r.notes),
    },
    meta: {
      phoneInvalid: !phoneResult.ok,
      skillsInvalid: skillsRes.invalid,
      availabilityInvalid: availRes.invalid,
      interestsInvalid: interestsRes.invalid,
      rawRowInvalid: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Zod v4 Schemas
// ---------------------------------------------------------------------------

export const importFilenameSchema = z
  .string({ message: "Please provide a valid filename." })
  .refine((val) => val.length >= 1 && val.length <= 120, {
    message: "Filename must be between 1 and 120 characters.",
  })
  .refine((val) => !FILENAME_FORBIDDEN_RE.test(val), {
    message: "Filename must not contain slashes or line breaks.",
  });

export const importIdempotencyKeySchema = z
  .string({ message: "An idempotency key is required for imports." })
  .trim()
  .min(1, "An idempotency key is required for imports.")
  .max(128, "Idempotency key must be 128 characters or fewer.");

export const importConflictModeSchema = z.enum(IMPORT_CONFLICT_MODES, {
  message: "Please choose a valid import conflict mode.",
});

export const importAppliedTagIdsSchema = z
  .array(z.string().uuid("One or more selected tags are invalid."))
  .transform((ids) => [...new Set(ids)])
  .refine((ids) => ids.length <= MAX_IMPORT_TAGS, {
    message: "At most 20 tags may be applied per import.",
  });

export const importDefaultSourceCodeSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((val) => {
    if (val === null || val === undefined) return null;
    const cleaned = val.replace(SINGLE_LINE_CTRL_RE, "").trim();
    return cleaned === "" ? null : cleaned;
  })
  .refine((val) => val === null || val.length <= 64, {
    message: "Default source code must be 64 characters or fewer.",
  });

export const columnMappingSchema = z
  .record(
    z.string(),
    z.union([z.string(), z.null()]),
  )
  .superRefine((mapping, ctx) => {
    const usedTargets = new Set<string>();
    for (const [header, target] of Object.entries(mapping)) {
      if (target === null || target.trim() === "") continue;
      const normalized = target.trim();
      if (!TARGET_COLUMN_SET.has(normalized)) {
        ctx.addIssue({
          code: "custom",
          path: [header],
          message: "One or more mapped columns are not supported.",
        });
        return;
      }
      if (usedTargets.has(normalized)) {
        ctx.addIssue({
          code: "custom",
          path: [header],
          message: "Each target column may only be mapped once.",
        });
        return;
      }
      usedTargets.add(normalized);
    }
  });

const importEnvelopeBaseSchema = z.object({
  filename: importFilenameSchema,
  conflict_mode: importConflictModeSchema,
  default_source_code: importDefaultSourceCodeSchema.optional().default(null),
  applied_tag_ids: importAppliedTagIdsSchema.optional().default([]),
  idempotency_key: importIdempotencyKeySchema.optional(),
  column_mapping: columnMappingSchema.optional(),
});

export const listImportsQuerySchema = z.object({
  limit: z.coerce
    .number({ message: "Limit must be a number between 1 and 50." })
    .int("Limit must be a whole number between 1 and 50.")
    .min(1, "Limit must be between 1 and 50.")
    .max(50, "Limit must be between 1 and 50.")
    .optional()
    .default(25),
});

export const listDuplicatesQuerySchema = z.object({
  limit: z.coerce
    .number({ message: "Limit must be a number between 1 and 50." })
    .int("Limit must be a whole number between 1 and 50.")
    .min(1, "Limit must be between 1 and 50.")
    .max(50, "Limit must be between 1 and 50.")
    .optional()
    .default(50),
});

const mergeChoiceSchema = z.enum(["primary", "secondary"], {
  message: "Field override choices must be either 'primary' or 'secondary'.",
});

export const mergeExternalIdOverridesSchema = z
  .object({
    van: mergeChoiceSchema.optional(),
    actblue: mergeChoiceSchema.optional(),
    action_network: mergeChoiceSchema.optional(),
    ngp: mergeChoiceSchema.optional(),
  })
  .strict();

export const mergeFieldOverridesSchema = z
  .object({
    first_name: mergeChoiceSchema.optional(),
    last_name: mergeChoiceSchema.optional(),
    email: mergeChoiceSchema.optional(),
    phone: mergeChoiceSchema.optional(),
    preferred_language: mergeChoiceSchema.optional(),
    ward_precinct: mergeChoiceSchema.optional(),
    preferred_contact_method: mergeChoiceSchema.optional(),
    source_code: mergeChoiceSchema.optional(),
    owner_person_id: mergeChoiceSchema.optional(),
    external_ids: mergeExternalIdOverridesSchema.optional(),
  })
  .strict();

export const mergePeopleSchema = z
  .object({
    primary_person_id: z
      .string({ message: "Please select a primary supporter record." })
      .uuid("Please select a valid primary supporter record."),
    secondary_person_id: z
      .string({ message: "Please select a duplicate supporter record." })
      .uuid("Please select a valid duplicate supporter record."),
    field_overrides: mergeFieldOverridesSchema.optional().default({}),
  })
  .strict()
  .refine((val) => val.primary_person_id !== val.secondary_person_id, {
    message: "Choose two different supporter records to merge.",
    path: ["secondary_person_id"],
  });

export type MergePeopleInput = z.infer<typeof mergePeopleSchema>;

/**
 * Resolves CSV header -> target column mapping, falling back to canonical header auto-matching
 * when `explicitMapping` is omitted.
 */
function resolveHeaderMapping(
  headers: ReadonlyArray<string>,
  explicitMapping?: Readonly<Record<string, string | null>>,
): Map<string, ImportTargetColumn> {
  const result = new Map<string, ImportTargetColumn>();
  const usedTargets = new Set<ImportTargetColumn>();

  if (explicitMapping) {
    for (const [header, target] of Object.entries(explicitMapping)) {
      if (!target || !target.trim()) continue;
      const trimmedTarget = target.trim() as ImportTargetColumn;
      if (TARGET_COLUMN_SET.has(trimmedTarget) && !usedTargets.has(trimmedTarget)) {
        result.set(header, trimmedTarget);
        usedTargets.add(trimmedTarget);
      }
    }
    return result;
  }

  for (const header of headers) {
    const normalized = header.trim().toLowerCase();
    const matched = HEADER_ALIASES[normalized];
    if (matched && !usedTargets.has(matched)) {
      result.set(header, matched);
      usedTargets.add(matched);
    }
  }
  return result;
}

function mapCsvRecordsToRawRows(
  records: ReadonlyArray<Record<string, string>>,
  mapping: Map<string, ImportTargetColumn>,
): Array<Record<string, string>> {
  return records.map((record) => {
    const mapped: Record<string, string> = {};
    for (const [header, target] of mapping.entries()) {
      if (header in record) {
        mapped[target] = record[header]!;
      }
    }
    // Preserve Action Network CSV bridge columns for normalizeImportRow even when unmapped explicitly.
    for (const [header, value] of Object.entries(record)) {
      const lower = header.trim().toLowerCase();
      if (lower === "can2_user_id" || lower === "uuid" || lower === "email_status") {
        mapped[lower] = value;
      }
    }
    return mapped;
  });
}

export interface ParsedImportRequest {
  ok: true;
  filename: string;
  conflictMode: ImportConflictMode;
  defaultSourceCode: string | null;
  appliedTagIds: string[];
  idempotencyKey: string | null;
  headers: string[];
  rows: NormalizedImportRowWithMeta[];
}

function parseOptionalJsonField(
  raw: FormDataEntryValue | null,
  fieldLabel: string,
): { ok: true; value: unknown } | ParseFailure {
  if (raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Please provide a valid ${fieldLabel}.`,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Please provide a valid ${fieldLabel}.`,
    };
  }
}

/**
 * Parses either `multipart/form-data` (CSV file upload) or `application/json`
 * (`csv_text` or pre-mapped `rows`) for both `/people/import/preview` and `/people/import`.
 * Enforces the 2 MiB raw byte limit BEFORE parsing regardless of `Content-Length`.
 */
export async function parseImportRequestPayload(
  request: NextRequest,
  options: { requireIdempotencyKey: boolean },
): Promise<ParsedImportRequest | ParseFailure> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: "Could not read the uploaded form data. Please try again.",
      };
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: "Please attach a CSV file to import.",
      };
    }

    if (fileEntry.size > MAX_IMPORT_CSV_BYTES) {
      return {
        ok: false,
        status: 413,
        code: "file_too_large",
        error: "CSV files must be 2 MiB or smaller.",
      };
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const decoded = decodeAndValidateCsvBytes(bytes);
    if (!decoded.ok) return decoded;

    const csvParsed = parseCsvRfc4180(decoded.text);
    if (!csvParsed.ok) return csvParsed;

    const mappingField = parseOptionalJsonField(
      formData.get("column_mapping"),
      "column mapping",
    );
    if (!mappingField.ok) return mappingField;

    const tagsField = parseOptionalJsonField(
      formData.get("applied_tag_ids"),
      "tag list",
    );
    if (!tagsField.ok) return tagsField;

    const filenameEntry = formData.get("filename");
    const rawFilename =
      typeof filenameEntry === "string" ? filenameEntry : fileEntry.name;
    const conflictModeEntry = formData.get("conflict_mode");
    const defaultSourceEntry = formData.get("default_source_code");
    const idempotencyEntry = formData.get("idempotency_key");

    const envParsed = importEnvelopeBaseSchema.safeParse({
      filename: rawFilename,
      conflict_mode:
        typeof conflictModeEntry === "string" ? conflictModeEntry : undefined,
      default_source_code:
        typeof defaultSourceEntry === "string" ? defaultSourceEntry : undefined,
      applied_tag_ids: tagsField.value,
      idempotency_key:
        typeof idempotencyEntry === "string" ? idempotencyEntry : undefined,
      column_mapping: mappingField.value,
    });

    if (!envParsed.success) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: humanizeZodError(
          envParsed.error,
          "Please check your import settings and try again.",
        ),
      };
    }

    if (options.requireIdempotencyKey && !envParsed.data.idempotency_key) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: "An idempotency key is required for imports.",
      };
    }

    const mapping = resolveHeaderMapping(
      csvParsed.headers,
      envParsed.data.column_mapping,
    );
    const rawRows = mapCsvRecordsToRawRows(csvParsed.records, mapping);

    return {
      ok: true,
      filename: envParsed.data.filename,
      conflictMode: envParsed.data.conflict_mode,
      defaultSourceCode: envParsed.data.default_source_code,
      appliedTagIds: envParsed.data.applied_tag_ids,
      idempotencyKey: envParsed.data.idempotency_key ?? null,
      headers: csvParsed.headers,
      rows: rawRows.map((row) => normalizeImportRow(row)),
    };
  }

  // JSON body path: enforce actual UTF-8 byte cap BEFORE JSON.parse
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Could not read the request body. Please try again.",
    };
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_IMPORT_CSV_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "file_too_large",
      error: "CSV files must be 2 MiB or smaller.",
    };
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Please send a valid JSON request body.",
    };
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Please send a valid JSON object.",
    };
  }

  const bodyObj = body as Record<string, unknown>;
  const hasCsvText = typeof bodyObj.csv_text === "string";
  const hasRows = "rows" in bodyObj && bodyObj.rows !== undefined;

  if (!hasCsvText && !hasRows) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Provide either CSV text or mapped rows to import.",
    };
  }
  if (hasCsvText && hasRows) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Provide either CSV text or mapped rows, not both.",
    };
  }

  const envParsed = importEnvelopeBaseSchema.safeParse({
    filename: bodyObj.filename,
    conflict_mode: bodyObj.conflict_mode,
    default_source_code: bodyObj.default_source_code,
    applied_tag_ids: bodyObj.applied_tag_ids,
    idempotency_key: bodyObj.idempotency_key,
    column_mapping: bodyObj.column_mapping,
  });

  if (!envParsed.success) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: humanizeZodError(
        envParsed.error,
        "Please check your import settings and try again.",
      ),
    };
  }

  if (options.requireIdempotencyKey && !envParsed.data.idempotency_key) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "An idempotency key is required for imports.",
    };
  }

  if (hasCsvText) {
    const csvParsed = parseCsvRfc4180(bodyObj.csv_text as string);
    if (!csvParsed.ok) return csvParsed;

    const mapping = resolveHeaderMapping(
      csvParsed.headers,
      envParsed.data.column_mapping,
    );
    const rawRows = mapCsvRecordsToRawRows(csvParsed.records, mapping);

    return {
      ok: true,
      filename: envParsed.data.filename,
      conflictMode: envParsed.data.conflict_mode,
      defaultSourceCode: envParsed.data.default_source_code,
      appliedTagIds: envParsed.data.applied_tag_ids,
      idempotencyKey: envParsed.data.idempotency_key ?? null,
      headers: csvParsed.headers,
      rows: rawRows.map((row) => normalizeImportRow(row)),
    };
  }

  if (!Array.isArray(bodyObj.rows)) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Rows must be provided as a list.",
    };
  }

  if (bodyObj.rows.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      status: 400,
      code: "row_limit_exceeded",
      error:
        "Imports are limited to 2,000 rows per file. Please split larger lists into multiple files.",
    };
  }

  return {
    ok: true,
    filename: envParsed.data.filename,
    conflictMode: envParsed.data.conflict_mode,
    defaultSourceCode: envParsed.data.default_source_code,
    appliedTagIds: envParsed.data.applied_tag_ids,
    idempotencyKey: envParsed.data.idempotency_key ?? null,
    headers: [],
    rows: bodyObj.rows.map((row) => normalizeImportRow(row)),
  };
}

// ---------------------------------------------------------------------------
// Transient Postgres Retry & Safe Error Mappers
// ---------------------------------------------------------------------------

const TRANSIENT_PG_CODES = new Set(["40P01", "40001"]);
const VALID_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_PCM_SET = new Set<string>(SUPPORTER_PREFERRED_CONTACT_METHODS);

export async function withTransientPgRetry<
  T extends { error: { code?: string | null; message?: string | null } | null },
>(
  fn: () => PromiseLike<T>,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    jitterMs?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 40;
  const jitterMs = options?.jitterMs ?? 40;
  const sleep =
    options?.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let attempt = 0;
  while (true) {
    const result = await fn();
    const errCode = result.error?.code ?? null;
    if (!errCode || !TRANSIENT_PG_CODES.has(errCode) || attempt >= maxRetries) {
      return result;
    }
    const backoff =
      baseDelayMs * 2 ** attempt + Math.floor(Math.random() * Math.max(1, jitterMs));
    await sleep(backoff);
    attempt += 1;
  }
}

export interface MappedC3aError {
  status: number;
  code: string;
  error: string;
}

export function mapImportRpcError(
  err: { code?: string | null; message?: string | null },
  route: string,
): MappedC3aError {
  const pgCode = err.code ?? "unknown";
  logger.error("People import RPC error", {
    route,
    pg_code: pgCode,
    message: err.message ?? "unknown",
  });

  switch (pgCode) {
    case "40P01":
    case "40001":
      return {
        status: 409,
        code: "concurrency_conflict",
        error: "Another update conflicted with this request. Please try again.",
      };
    case "P0002":
      return {
        status: 404,
        code: "not_found",
        error: "One or more selected tags could not be found in this workspace.",
      };
    case "42501":
      return {
        status: 403,
        code: "forbidden",
        error: "You don't have permission to perform this action.",
      };
    case "22023":
    case "23514":
    case "22P02":
      return {
        status: 400,
        code: "validation_error",
        error: "Please check the submitted fields and try again.",
      };
    default:
      return {
        status: 500,
        code: "server_error",
        error: "Something went wrong while processing your request. Please try again.",
      };
  }
}

export function mapMergeRpcError(
  err: { code?: string | null; message?: string | null },
  route: string,
): MappedC3aError {
  const pgCode = err.code ?? "unknown";
  const rawMessage = err.message ?? "";
  logger.error("People merge RPC error", {
    route,
    pg_code: pgCode,
    message: rawMessage || "unknown",
  });

  if (pgCode === "P0001") {
    if (rawMessage.includes("active_call_lease")) {
      return {
        status: 409,
        code: "active_call_lease",
        error:
          "One of these supporters is currently leased in an active call session. Finish or release the call before merging.",
      };
    }
    if (rawMessage.includes("dual_portal_accounts")) {
      return {
        status: 409,
        code: "dual_portal_accounts",
        error:
          "Both supporter records have active volunteer portal accounts and cannot be merged automatically.",
      };
    }
    if (rawMessage.includes("portal_email_mismatch")) {
      return {
        status: 409,
        code: "portal_email_mismatch",
        error:
          "The duplicate record has a volunteer portal login tied to its email address. Keep that email address as the surviving email to merge these records.",
      };
    }
    return {
      status: 409,
      code: "concurrency_conflict",
      error: "This merge could not be completed because the records changed. Please review and try again.",
    };
  }

  switch (pgCode) {
    case "40P01":
    case "40001":
      return {
        status: 409,
        code: "concurrency_conflict",
        error: "Another update conflicted with this request. Please try again.",
      };
    case "P0002":
      return {
        status: 404,
        code: "not_found",
        error: "One or both supporter records could not be found in this workspace.",
      };
    case "42501":
      return {
        status: 403,
        code: "forbidden",
        error: "You don't have permission to perform this action.",
      };
    case "22023":
    case "23514":
    case "22P02":
      return {
        status: 400,
        code: "validation_error",
        error: "Please check the submitted fields and try again.",
      };
    default:
      return {
        status: 500,
        code: "server_error",
        error: "Something went wrong while processing your request. Please try again.",
      };
  }
}

export function isValidImportEmail(email: string): boolean {
  return (
    email.length > 0 &&
    email.length <= 320 &&
    !SINGLE_LINE_CTRL_RE.test(email) &&
    VALID_EMAIL_RE.test(email)
  );
}

export function isValidContactMethod(value: string): boolean {
  return VALID_PCM_SET.has(value);
}

export function isValidExternalSystem(value: string): value is ExternalIdSystem {
  return EXTERNAL_SYSTEM_SET.has(value);
}
