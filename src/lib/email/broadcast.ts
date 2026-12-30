import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import {
  computeBoundedRetryDelayMs,
  freezeOrLoadQueuePayload,
} from "@/lib/email/payload-freeze";
import {
  getFromAddress,
  sendSingleEmail,
  type ResendEmailInput,
} from "@/lib/email/resend";
import { escapeHtml, resolveBrandColor } from "@/lib/email/template-renderer";
import type { Database, Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken } from "@/lib/tokens";
import { getContrastInk } from "@/lib/ui/format";

export const MAX_BROADCAST_RECIPIENTS = 5000;
export const DEFAULT_BROADCAST_BATCH_SIZE = 25;
export const DEFAULT_BROADCAST_PER_ORG_CAP = 50;
export const DEFAULT_BROADCAST_THROTTLE_MS = 150;
export const DEFAULT_BROADCAST_PHASE_BUDGET_MS = 15_000;
export const MAX_BROADCAST_ATTEMPTS = 3;
export const BROADCAST_TEST_SEND_HOURLY_LIMIT = 5;
export const BROADCAST_DRAIN_PER_RUN_ESTIMATE = 75;
export const BROADCAST_CRON_INTERVAL_MINUTES = 15;

export const BROADCAST_AUDIENCE_TYPES = [
  "segment",
  "event_attendees",
] as const;

export const BROADCAST_EVENT_RSVP_SCOPES = [
  "confirmed",
  "attended",
  "all_active",
] as const;

export const BROADCAST_STATUSES = [
  "draft",
  "queued",
  "sending",
  "sent",
  "cancelled",
] as const;

export type BroadcastAudienceType = (typeof BROADCAST_AUDIENCE_TYPES)[number];
export type BroadcastEventRsvpScope =
  (typeof BROADCAST_EVENT_RSVP_SCOPES)[number];
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

const CRLF_RE = /[\r\n]/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const QUERY_CHUNK_SIZE = 200;

function isValidHttpsUrl(raw: string): boolean {
  if (!raw || /\s/.test(raw) || CTRL_RE.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

function chunkArray<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// 1. Canonical Postgres jsonb::text SHA-256 (matches queue_broadcast_email)
// ---------------------------------------------------------------------------

function formatPostgresJsonb(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatPostgresJsonb(item)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    entries.sort(([a], [b]) => {
      const aBuf = Buffer.from(a, "utf8");
      const bBuf = Buffer.from(b, "utf8");
      if (aBuf.length !== bBuf.length) {
        return aBuf.length - bBuf.length;
      }
      return Buffer.compare(aBuf, bBuf);
    });
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}: ${formatPostgresJsonb(v)}`)
      .join(", ")}}`;
  }
  return "null";
}

export function computePostgresJsonbSha256(value: unknown): string {
  const canonical = formatPostgresJsonb(value);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// 2. Unsubscribe URL + Safe Markdown Broadcast Renderer
// ---------------------------------------------------------------------------

export function buildBroadcastUnsubscribeUrl(
  appBaseUrl: string,
  personId: string,
  keyVersion: number,
  secrets: Readonly<Record<string, string>>,
): string {
  const rawToken = deriveRawToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets,
  });
  return `${normalizeBaseUrl(appBaseUrl)}/unsubscribe/${rawToken}?scope=broadcast`;
}

// Matches inline tokens AFTER HTML escaping:
// 1. Links: [label](url) (not preceded by '!' so images stay escaped text)
// 2. Bold: **text**
// 3. Italic: *text*
const INLINE_TOKEN_RE =
  /(!\[[^\]\r\n]*\]\([^\s)]*\))|(\[([^\]\r\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*)/g;

function unescapeBasicEntitiesForUrlCheck(escaped: string): string {
  return escaped
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function renderInlineMarkdownHtml(rawText: string, linkColor: string): string {
  const escaped = escapeHtml(rawText);
  return escaped.replace(
    INLINE_TOKEN_RE,
    (
      fullMatch,
      imageMatch: string | undefined,
      _linkFull: string | undefined,
      linkLabel: string | undefined,
      linkHrefEscaped: string | undefined,
      _boldFull: string | undefined,
      boldText: string | undefined,
      _italicFull: string | undefined,
      italicText: string | undefined,
    ) => {
      if (imageMatch) {
        return imageMatch;
      }
      if (linkLabel !== undefined && linkHrefEscaped !== undefined) {
        const candidateUrl = unescapeBasicEntitiesForUrlCheck(linkHrefEscaped);
        if (!isValidHttpsUrl(candidateUrl)) {
          return fullMatch;
        }
        return `<a href="${escapeHtml(candidateUrl)}" style="color:${linkColor};text-decoration:underline;font-weight:600;">${linkLabel}</a>`;
      }
      if (boldText !== undefined) {
        return `<strong>${boldText}</strong>`;
      }
      if (italicText !== undefined) {
        return `<em>${italicText}</em>`;
      }
      return fullMatch;
    },
  );
}

export function renderBroadcastMarkdownToHtml(
  markdown: string,
  linkColor = "#5B3E8C",
): string {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return "";

  const blocks = normalized.split(/\n{2,}/);
  const parts: string[] = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const nonEmpty = lines.filter((l) => l.trim() !== "");
    if (nonEmpty.length === 0) continue;

    if (nonEmpty.every((l) => /^-\s+/.test(l.trimStart()))) {
      const items = nonEmpty
        .map((l) => l.trimStart().replace(/^-\s+/, ""))
        .map(
          (item) =>
            `<li style="margin:0 0 6px;color:#1B1426;font-size:15px;line-height:1.55;">${renderInlineMarkdownHtml(item, linkColor)}</li>`,
        )
        .join("");
      parts.push(`<ul style="margin:0 0 16px;padding-left:22px;">${items}</ul>`);
      continue;
    }

    const joined = nonEmpty
      .map((l) => renderInlineMarkdownHtml(l, linkColor))
      .join("<br />");
    parts.push(
      `<p style="margin:0 0 16px;color:#1B1426;font-size:15px;line-height:1.6;">${joined}</p>`,
    );
  }

  return parts.join("\n");
}

function renderInlineMarkdownText(rawText: string): string {
  return rawText.replace(
    INLINE_TOKEN_RE,
    (
      fullMatch,
      imageMatch: string | undefined,
      _linkFull: string | undefined,
      linkLabel: string | undefined,
      linkHref: string | undefined,
      _boldFull: string | undefined,
      boldText: string | undefined,
      _italicFull: string | undefined,
      italicText: string | undefined,
    ) => {
      if (imageMatch) return imageMatch;
      if (linkLabel !== undefined && linkHref !== undefined) {
        return isValidHttpsUrl(linkHref) ? `${linkLabel} (${linkHref})` : fullMatch;
      }
      if (boldText !== undefined) return boldText;
      if (italicText !== undefined) return italicText;
      return fullMatch;
    },
  );
}

export function renderBroadcastMarkdownToText(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n{2,}/)
    .map((block) =>
      block
        .split("\n")
        .map((line) => {
          const trimmed = line.trimStart();
          if (/^-\s+/.test(trimmed)) {
            return `- ${renderInlineMarkdownText(trimmed.replace(/^-\s+/, ""))}`;
          }
          return renderInlineMarkdownText(line);
        })
        .join("\n"),
    )
    .join("\n\n");
}

export interface RenderBroadcastEmailInput {
  from: string;
  to: string;
  replyTo?: string | null;
  orgName: string;
  brandColor?: string | null;
  subject: string;
  previewText?: string | null;
  bodyMarkdown: string;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  paidForBy?: string | null;
  mailingAddress?: string | null;
  unsubscribeUrl?: string | null;
  isTest?: boolean;
  tags?: Array<{ name: string; value: string }>;
}

export function renderBroadcastEmail(
  input: RenderBroadcastEmailInput,
): ResendEmailInput {
  const brand = resolveBrandColor(input.brandColor);
  const ink = getContrastInk(brand);
  const isTest = Boolean(input.isTest);
  const cleanSubject = (isTest ? `[TEST] ${input.subject}` : input.subject)
    .replace(CRLF_RE, " ")
    .trim();

  const bodyHtml = renderBroadcastMarkdownToHtml(input.bodyMarkdown, brand);
  const bodyText = renderBroadcastMarkdownToText(input.bodyMarkdown);

  const preheaderHtml = input.previewText?.trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(input.previewText.trim())}</div>`
    : "";

  const ctaValid =
    Boolean(input.ctaLabel?.trim()) &&
    Boolean(input.ctaUrl?.trim()) &&
    isValidHttpsUrl(input.ctaUrl!.trim());

  const ctaHtml = ctaValid
    ? `<p style="margin:24px 0 8px;">
         <a href="${escapeHtml(input.ctaUrl!.trim())}" style="display:inline-block;background:${brand};color:${ink};text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px;">
           ${escapeHtml(input.ctaLabel!.trim())}
         </a>
       </p>`
    : "";

  const paidForBy = input.paidForBy?.trim() ?? "";
  const mailingAddress = input.mailingAddress?.trim() ?? "";
  const unsubscribeHref = isTest
    ? "#test-unsubscribe"
    : input.unsubscribeUrl?.trim() || "";

  const disclosureHtmlParts: string[] = [];
  if (paidForBy) {
    disclosureHtmlParts.push(
      `<p style="margin:0 0 6px;font-size:12px;color:#544A66;">${escapeHtml(paidForBy)}</p>`,
    );
  }
  if (mailingAddress) {
    disclosureHtmlParts.push(
      `<p style="margin:0 0 6px;font-size:12px;color:#544A66;">${escapeHtml(mailingAddress)}</p>`,
    );
  }
  if (unsubscribeHref) {
    const label = isTest
      ? "Unsubscribe from campaign updates (disabled in test preview)"
      : "Unsubscribe from campaign updates";
    disclosureHtmlParts.push(
      `<p style="margin:8px 0 0;font-size:12px;color:#544A66;">
         <a href="${escapeHtml(unsubscribeHref)}" style="color:#544A66;text-decoration:underline;">${label}</a>
       </p>`,
    );
  }

  const testBannerHtml = isTest
    ? `<div style="background:#F3EEF9;border-bottom:1px solid #D8CCE8;padding:10px 28px;font-size:12px;color:#412B66;font-weight:600;">
         Test email preview &mdash; sent only to you. The unsubscribe link below is disabled.
       </div>`
    : "";

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
    <title>${escapeHtml(cleanSubject)}</title>
  </head>
  <body style="margin:0;padding:24px 12px;background:#F7F5FA;color:#1B1426;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    ${preheaderHtml}
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #D8CCE8;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="background:${brand};padding:20px 28px;">
          <p style="margin:0;color:${ink};font-size:15px;font-weight:700;letter-spacing:0.01em;">${escapeHtml(input.orgName)}</p>
        </td>
      </tr>
      ${testBannerHtml ? `<tr><td>${testBannerHtml}</td></tr>` : ""}
      <tr>
        <td style="padding:28px;">
          ${bodyHtml}
          ${ctaHtml}
        </td>
      </tr>
      <tr>
        <td style="padding:18px 28px;background:#F7F5FA;border-top:1px solid #E8E1F0;">
          ${disclosureHtmlParts.join("\n")}
          <p style="margin:10px 0 0;font-size:11px;color:#6E6580;">Sent via Taro</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textParts: string[] = [];
  if (isTest) {
    textParts.push("[TEST EMAIL PREVIEW — Unsubscribe link disabled]");
  }
  textParts.push(bodyText);
  if (ctaValid) {
    textParts.push(`${input.ctaLabel!.trim()}: ${input.ctaUrl!.trim()}`);
  }
  const footerLines: string[] = [];
  if (paidForBy) footerLines.push(paidForBy);
  if (mailingAddress) footerLines.push(mailingAddress);
  if (!isTest && unsubscribeHref) {
    footerLines.push(`Unsubscribe from campaign updates: ${unsubscribeHref}`);
  } else if (isTest) {
    footerLines.push("Unsubscribe from campaign updates: (disabled in test preview)");
  }
  footerLines.push(`Sent by ${input.orgName} via Taro`);
  textParts.push("---\n" + footerLines.join("\n"));

  const headers: Record<string, string> = {};
  if (!isTest && input.unsubscribeUrl?.trim()) {
    headers["List-Unsubscribe"] = `<${input.unsubscribeUrl.trim()}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  return {
    from: input.from,
    to: input.to,
    subject: cleanSubject,
    html,
    text: textParts.filter(Boolean).join("\n\n"),
    ...(input.replyTo?.trim() ? { reply_to: input.replyTo.trim() } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
  };
}

// ---------------------------------------------------------------------------
// 3. Zod v4 Validation Schemas & Safe RPC Error Mapper
// ---------------------------------------------------------------------------

const optionalNullableSingleLine = (maxLen: number, label: string) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((val) => {
      if (val === null || val === undefined) return null;
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((val) => val === null || !CRLF_RE.test(val), {
      message: `${label} cannot contain line breaks.`,
    })
    .refine((val) => val === null || val.length <= maxLen, {
      message: `${label} must be ${maxLen} characters or fewer.`,
    });

const broadcastBaseFields = {
  title: z
    .string({ message: "Broadcast title is required." })
    .trim()
    .min(1, "Broadcast title is required.")
    .max(160, "Broadcast title must be 160 characters or fewer."),
  subject: z
    .string({ message: "Email subject is required." })
    .trim()
    .min(1, "Email subject is required.")
    .max(200, "Email subject must be 200 characters or fewer.")
    .refine((val) => !CRLF_RE.test(val), {
      message: "Email subject cannot contain line breaks.",
    }),
  preview_text: optionalNullableSingleLine(200, "Preview text"),
  body_markdown: z
    .string({ message: "Email body is required." })
    .max(20000, "Email body must be 20,000 characters or fewer.")
    .refine((val) => val.trim().length >= 1, {
      message: "Email body is required.",
    }),
  cta_label: optionalNullableSingleLine(80, "Button label"),
  cta_url: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((val) => {
      if (val === null || val === undefined) return null;
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((val) => val === null || isValidHttpsUrl(val), {
      message: "Button link must be a valid https:// URL.",
    }),
  audience_type: z.enum(BROADCAST_AUDIENCE_TYPES, {
    message: "Please choose either a saved segment or event attendees.",
  }),
  segment_id: z
    .string()
    .uuid("Please select a valid saved segment.")
    .nullable()
    .optional(),
  event_id: z
    .string()
    .uuid("Please select a valid event.")
    .nullable()
    .optional(),
  event_rsvp_scope: z
    .enum(BROADCAST_EVENT_RSVP_SCOPES, {
      message: "Please choose a valid attendee scope.",
    })
    .nullable()
    .optional(),
};

function refineBroadcastFields(
  val: {
    cta_label: string | null;
    cta_url: string | null;
    audience_type: BroadcastAudienceType;
    segment_id?: string | null;
    event_id?: string | null;
    event_rsvp_scope?: BroadcastEventRsvpScope | null;
  },
  ctx: z.RefinementCtx,
): void {
  if ((val.cta_label === null) !== (val.cta_url === null)) {
    ctx.addIssue({
      code: "custom",
      path: [val.cta_label === null ? "cta_label" : "cta_url"],
      message: "Provide both a button label and an https:// URL, or leave both blank.",
    });
  }

  if (val.audience_type === "segment") {
    if (!val.segment_id) {
      ctx.addIssue({
        code: "custom",
        path: ["segment_id"],
        message: "Please select a saved segment for this broadcast.",
      });
    }
    if (val.event_id) {
      ctx.addIssue({
        code: "custom",
        path: ["event_id"],
        message: "Remove the event selection when targeting a saved segment.",
      });
    }
    if (val.event_rsvp_scope) {
      ctx.addIssue({
        code: "custom",
        path: ["event_rsvp_scope"],
        message: "Attendee scope only applies to event attendee broadcasts.",
      });
    }
  } else {
    if (!val.event_id) {
      ctx.addIssue({
        code: "custom",
        path: ["event_id"],
        message: "Please select an event for this broadcast.",
      });
    }
    if (!val.event_rsvp_scope) {
      ctx.addIssue({
        code: "custom",
        path: ["event_rsvp_scope"],
        message: "Please choose which event attendees should receive this broadcast.",
      });
    }
    if (val.segment_id) {
      ctx.addIssue({
        code: "custom",
        path: ["segment_id"],
        message: "Remove the saved segment when targeting event attendees.",
      });
    }
  }
}

export const createBroadcastSchema = z
  .object(broadcastBaseFields)
  .strict()
  .superRefine(refineBroadcastFields);

export const updateBroadcastSchema = z
  .object(broadcastBaseFields)
  .strict()
  .superRefine(refineBroadcastFields);

export const queueBroadcastSchema = z
  .object({
    expected_updated_at: z
      .string({ message: "Missing draft version timestamp. Refresh and try again." })
      .trim()
      .min(1, "Missing draft version timestamp. Refresh and try again.")
      .refine((val) => Number.isFinite(Date.parse(val)), {
        message: "Invalid draft version timestamp. Refresh and try again.",
      }),
    expected_segment_hash: z
      .string()
      .trim()
      .regex(HEX64_RE, "Invalid segment snapshot hash. Refresh and try again.")
      .nullable()
      .optional(),
  })
  .strict();

export interface MappedBroadcastError {
  status: number;
  code: string;
  error: string;
}

export function mapBroadcastRpcError(
  err: { code?: string | null; message?: string | null },
  route: string,
): MappedBroadcastError {
  const pgCode = err.code ?? "unknown";
  const rawMessage = err.message ?? "";
  logger.error("Broadcast RPC error", {
    route,
    pg_code: pgCode,
    message: rawMessage || "unknown",
  });

  if (pgCode === "P0001") {
    if (rawMessage.includes("draft_modified")) {
      return {
        status: 409,
        code: "draft_modified",
        error:
          "This draft was updated since you opened it. Refresh and review the latest version before sending.",
      };
    }
    if (rawMessage.includes("segment_modified")) {
      return {
        status: 409,
        code: "segment_modified",
        error:
          "The linked saved segment changed since you previewed the audience. Refresh the recipient count before sending.",
      };
    }
    if (rawMessage.includes("broadcast_not_cancellable")) {
      return {
        status: 409,
        code: "broadcast_not_cancellable",
        error: "This broadcast has already finished sending or been canceled.",
      };
    }
    if (rawMessage.includes("Only draft broadcasts")) {
      return {
        status: 409,
        code: "not_draft",
        error: "Only draft broadcasts can be edited or deleted.",
      };
    }
    if (rawMessage.includes("not in draft status")) {
      return {
        status: 409,
        code: "not_draft",
        error: "This broadcast has already been queued or canceled.",
      };
    }
    if (rawMessage.includes("Event must be published")) {
      return {
        status: 409,
        code: "event_not_published",
        error: "Publish the event before queuing an attendee broadcast.",
      };
    }
    return {
      status: 409,
      code: "conflict",
      error: "This broadcast could not be updated because its status changed.",
    };
  }

  if (pgCode === "22023") {
    if (rawMessage.includes("empty_audience")) {
      return {
        status: 400,
        code: "empty_audience",
        error:
          "No eligible recipients match this audience after applying opt-outs and email suppressions.",
      };
    }
    if (rawMessage.includes("recipient_cap_exceeded")) {
      return {
        status: 400,
        code: "recipient_cap_exceeded",
        error:
          "This audience exceeds the 5,000-recipient limit per broadcast. Narrow your segment and try again.",
      };
    }
    return {
      status: 400,
      code: "validation_error",
      error: "Please check the broadcast fields and try again.",
    };
  }

  switch (pgCode) {
    case "P0002":
      return {
        status: 404,
        code: "not_found",
        error: "The requested broadcast, segment, or event could not be found in this workspace.",
      };
    case "42501":
      return {
        status: 403,
        code: "forbidden",
        error: "You don't have permission to access or send this broadcast.",
      };
    case "23514":
    case "22P02":
      return {
        status: 400,
        code: "validation_error",
        error: "Please check the broadcast fields and try again.",
      };
    default:
      return {
        status: 500,
        code: "server_error",
        error: "Something went wrong while processing this broadcast. Please try again.",
      };
  }
}

// ---------------------------------------------------------------------------
// 4. Live Financial Access Check & Audience Estimate
// ---------------------------------------------------------------------------

export interface BroadcastRowForAccess {
  id: string;
  org_id: string;
  audience_type: string;
  segment_id: string | null;
  requires_financial_access: boolean;
}

export async function isBroadcastFinancialLive(
  admin: SupabaseClient<Database>,
  broadcast: BroadcastRowForAccess,
): Promise<boolean> {
  if (broadcast.requires_financial_access) {
    return true;
  }
  if (broadcast.audience_type !== "segment" || !broadcast.segment_id) {
    return false;
  }
  const { data: seg } = await admin
    .from("saved_segments")
    .select("requires_financial_access, filter_spec")
    .eq("id", broadcast.segment_id)
    .eq("org_id", broadcast.org_id)
    .maybeSingle();
  if (!seg) {
    // Fail closed if segment is missing
    return true;
  }
  const spec =
    seg.filter_spec && typeof seg.filter_spec === "object" && !Array.isArray(seg.filter_spec)
      ? (seg.filter_spec as Record<string, unknown>)
      : {};
  return (
    seg.requires_financial_access || spec.activity_type === "donation_pledge"
  );
}

export function estimateDrainMinutes(eligibleCount: number): number {
  if (eligibleCount <= 0) return 0;
  return (
    Math.ceil(eligibleCount / BROADCAST_DRAIN_PER_RUN_ESTIMATE) *
    BROADCAST_CRON_INTERVAL_MINUTES
  );
}

export interface BroadcastEstimateBreakdown {
  missing_or_bounced_email: number;
  opted_out: number;
  suppressed: number;
  do_not_contact: number;
}

export interface BroadcastEstimateResult {
  eligible_count: number;
  segment_hash: string | null;
  estimated_drain_minutes: number;
  exceeds_cap: boolean;
  breakdown: BroadcastEstimateBreakdown;
}

export async function estimateBroadcastAudience(params: {
  admin: SupabaseClient<Database>;
  orgId: string;
  actorUserId: string;
  actorAal: string;
  broadcast: {
    audience_type: string;
    segment_id: string | null;
    event_id: string | null;
    event_rsvp_scope: string | null;
  };
}): Promise<BroadcastEstimateResult> {
  const { admin, orgId, actorUserId, actorAal, broadcast } = params;

  if (broadcast.audience_type === "event_attendees" && broadcast.event_id) {
    const allowedStatuses =
      broadcast.event_rsvp_scope === "confirmed"
        ? ["confirmed"]
        : broadcast.event_rsvp_scope === "attended"
          ? ["attended"]
          : ["confirmed", "attended"];

    const { data: rsvpRows, error: rsvpErr } = await admin
      .from("rsvps")
      .select("person_id")
      .eq("org_id", orgId)
      .eq("event_id", broadcast.event_id)
      .in("status", allowedStatuses);

    if (rsvpErr) {
      throw new Error(rsvpErr.code ?? "estimate_event_failed");
    }

    const rsvpPersonIds = [
      ...new Set((rsvpRows ?? []).map((row) => row.person_id)),
    ];
    const candidateEmails = new Set<string>();
    const breakdown: BroadcastEstimateBreakdown = {
      missing_or_bounced_email: 0,
      opted_out: 0,
      suppressed: 0,
      do_not_contact: 0,
    };
    for (const chunk of chunkArray(rsvpPersonIds, QUERY_CHUNK_SIZE)) {
      const { data: peopleRows, error: peopleErr } = await admin
        .from("people")
        .select("email, do_not_contact, bad_email, broadcast_opt_out")
        .eq("org_id", orgId)
        .in("id", chunk);
      if (peopleErr) {
        throw new Error(peopleErr.code ?? "estimate_event_people_failed");
      }
      for (const person of peopleRows ?? []) {
        if (person.do_not_contact) {
          breakdown.do_not_contact += 1;
          continue;
        }
        if (person.bad_email || !person.email?.trim()) {
          breakdown.missing_or_bounced_email += 1;
          continue;
        }
        if (person.broadcast_opt_out) {
          breakdown.opted_out += 1;
          continue;
        }
        candidateEmails.add(person.email.toLowerCase());
      }
    }

    const suppressed = new Set<string>();
    for (const chunk of chunkArray([...candidateEmails], QUERY_CHUNK_SIZE)) {
      const { data: supRows, error: supErr } = await admin
        .from("email_suppressions")
        .select("email")
        .in("email", chunk);
      if (supErr) {
        throw new Error(supErr.code ?? "estimate_suppressions_failed");
      }
      for (const s of supRows ?? []) {
        suppressed.add(s.email.toLowerCase());
      }
    }

    let eligibleCount = 0;
    for (const email of candidateEmails) {
      if (suppressed.has(email)) {
        breakdown.suppressed += 1;
      } else {
        eligibleCount += 1;
      }
    }

    return {
      eligible_count: eligibleCount,
      segment_hash: null,
      estimated_drain_minutes: estimateDrainMinutes(eligibleCount),
      exceeds_cap: eligibleCount > MAX_BROADCAST_RECIPIENTS,
      breakdown,
    };
  }

  // Segment audience
  if (!broadcast.segment_id) {
    throw new Error("segment_missing");
  }

  const { data: seg, error: segErr } = await admin
    .from("saved_segments")
    .select("id, filter_spec")
    .eq("id", broadcast.segment_id)
    .eq("org_id", orgId)
    .maybeSingle();

  if (segErr || !seg) {
    throw new Error(segErr?.code ?? "P0002");
  }

  const segmentHash = computePostgresJsonbSha256(seg.filter_spec);
  const candidateByPerson = new Map<string, string>();
  const breakdown: BroadcastEstimateBreakdown = {
    missing_or_bounced_email: 0,
    opted_out: 0,
    suppressed: 0,
    do_not_contact: 0,
  };
  const pageSize = 100;
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && page <= 60) {
    const { data: rows, error: listErr } = await admin.rpc(
      "list_org_supporters",
      {
        p_org_id: orgId,
        p_actor_user_id: actorUserId,
        p_actor_aal: actorAal,
        p_segment_id: broadcast.segment_id,
        p_include_dnc: true,
        p_page: page,
        p_page_size: pageSize,
      },
    );

    if (listErr) {
      throw new Error(listErr.code ?? "estimate_segment_failed");
    }

    const batch = rows ?? [];
    if (batch.length === 0) break;

    const totalCount = Number(batch[0]?.total_count ?? 0);
    totalPages = Math.ceil(totalCount / pageSize);

    for (const row of batch) {
      if (row.do_not_contact) {
        breakdown.do_not_contact += 1;
        continue;
      }
      if (row.bad_email || !row.email?.trim()) {
        breakdown.missing_or_bounced_email += 1;
        continue;
      }
      if (row.is_email_suppressed) {
        breakdown.suppressed += 1;
        continue;
      }
      candidateByPerson.set(row.person_id, row.email.toLowerCase());
    }

    page += 1;
  }

  // Check broadcast_opt_out (not returned by list_org_supporters)
  const optedOutPersons = new Set<string>();
  for (const chunk of chunkArray([...candidateByPerson.keys()], QUERY_CHUNK_SIZE)) {
    const { data: peopleRows, error: pErr } = await admin
      .from("people")
      .select("id, broadcast_opt_out")
      .eq("org_id", orgId)
      .in("id", chunk);
    if (pErr) {
      throw new Error(pErr.code ?? "estimate_optout_failed");
    }
    for (const p of peopleRows ?? []) {
      if (p.broadcast_opt_out) {
        optedOutPersons.add(p.id);
      }
    }
  }

  const eligibleEmails = new Set<string>();
  for (const [personId, email] of candidateByPerson.entries()) {
    if (optedOutPersons.has(personId)) {
      breakdown.opted_out += 1;
    } else {
      eligibleEmails.add(email);
    }
  }

  const eligibleCount = eligibleEmails.size;
  return {
    eligible_count: eligibleCount,
    segment_hash: segmentHash,
    estimated_drain_minutes: estimateDrainMinutes(eligibleCount),
    exceeds_cap: eligibleCount > MAX_BROADCAST_RECIPIENTS,
    breakdown,
  };
}

// ---------------------------------------------------------------------------
// 5. Cron Phase 4 Drain: processBroadcastSends
// ---------------------------------------------------------------------------

interface ClaimedBroadcastSendRow {
  id: string;
  org_id: string;
  broadcast_id: string;
  person_id: string | null;
  recipient_email_hash: string;
  attempt_count: number;
  claim_expires_at: string;
  rendered_payload: Json | null;
  payload_frozen_at: string | null;
}

export interface ProcessBroadcastsOptions {
  apiKey?: string;
  timeoutMs?: number;
  throttleMs?: number;
  phaseBudgetMs?: number;
  batchSize?: number;
  perOrgCap?: number;
  maxRetryDelayMs?: number;
}

export interface ProcessBroadcastsSummary {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  suppressed: number;
  cancelled: number;
  deferred: number;
  budgetExceeded: boolean;
}

type CounterColumn =
  | "sent_count"
  | "failed_count"
  | "suppressed_count"
  | "unknown_count";

async function incrementBroadcastCounter(
  admin: SupabaseClient<Database>,
  orgId: string,
  broadcastId: string,
  column: CounterColumn,
): Promise<void> {
  const { data: current } = await admin
    .from("broadcast_emails")
    .select(column)
    .eq("id", broadcastId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (!current) return;
  const currentVal = Number((current as Record<string, unknown>)[column] ?? 0);
  await admin
    .from("broadcast_emails")
    .update({ [column]: currentVal + 1 } as never)
    .eq("id", broadcastId)
    .eq("org_id", orgId);
}

function computeBroadcastEmailHash(
  orgId: string,
  broadcastId: string,
  email: string,
): string {
  return createHash("sha256")
    .update(`${orgId}:${broadcastId}:${email.trim().toLowerCase()}`, "utf8")
    .digest("hex");
}

export async function processBroadcastSends(
  options: ProcessBroadcastsOptions = {},
): Promise<ProcessBroadcastsSummary> {
  const summary: ProcessBroadcastsSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
    cancelled: 0,
    deferred: 0,
    budgetExceeded: false,
  };

  const startedAt = Date.now();
  const phaseBudgetMs =
    options.phaseBudgetMs ?? DEFAULT_BROADCAST_PHASE_BUDGET_MS;
  const throttleMs = options.throttleMs ?? DEFAULT_BROADCAST_THROTTLE_MS;
  const batchSize = options.batchSize ?? DEFAULT_BROADCAST_BATCH_SIZE;
  const perOrgCap = options.perOrgCap ?? DEFAULT_BROADCAST_PER_ORG_CAP;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;

  const admin = createSupabaseAdminClient();
  const env = getServerEnv();
  const touchedBroadcastIds = new Set<string>();

  let fromAddress: string | null = null;
  try {
    fromAddress = getFromAddress();
  } catch {
    fromAddress = null;
  }

  let processedAny = false;

  while (Date.now() - startedAt < phaseBudgetMs) {
    const { data: claimedData, error: claimErr } = await admin.rpc(
      "claim_broadcast_sends_batch",
      {
        p_limit: batchSize,
        p_per_org_cap: perOrgCap,
      },
    );

    if (claimErr) {
      logger.error("claim_broadcast_sends_batch RPC failed", {
        code: claimErr.code,
      });
      throw new Error(
        `claim_broadcast_sends_batch failed: ${claimErr.code ?? "unknown"}`,
      );
    }

    const rows = (claimedData ?? []) as ClaimedBroadcastSendRow[];
    if (rows.length === 0) {
      break;
    }

    summary.claimed += rows.length;
    for (const r of rows) {
      touchedBroadcastIds.add(r.broadcast_id);
    }

    for (const send of rows) {
      if (Date.now() - startedAt >= phaseBudgetMs) {
        summary.budgetExceeded = true;
        // Release unclaimed-in-this-run row back to pending without burning an attempt
        await admin
          .from("broadcast_sends")
          .update({
            status: "pending",
            claim_expires_at: null,
            attempt_count: Math.max(0, send.attempt_count - 1),
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.deferred += 1;
        continue;
      }

      if (processedAny && throttleMs > 0) {
        await sleep(throttleMs);
      }
      processedAny = true;

      // 1. Pre-send re-check of parent broadcast status and org settings
      const [{ data: broadcast }, { data: org }, { data: orgSettings }] =
        await Promise.all([
          admin
            .from("broadcast_emails")
            .select(
              "id, org_id, status, subject, preview_text, body_markdown, cta_label, cta_url",
            )
            .eq("id", send.broadcast_id)
            .eq("org_id", send.org_id)
            .maybeSingle(),
          admin
            .from("orgs")
            .select("id, name, brand_color, status")
            .eq("id", send.org_id)
            .maybeSingle(),
          admin
            .from("org_private_settings")
            .select("contact_email, mailing_address, paid_for_by")
            .eq("org_id", send.org_id)
            .maybeSingle(),
        ]);

      if (
        !broadcast ||
        (broadcast.status !== "queued" && broadcast.status !== "sending")
      ) {
        const { data: cancelledRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "cancelled",
            claim_expires_at: null,
            last_error: "broadcast_cancelled",
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (cancelledRow) {
          summary.cancelled += 1;
        }
        continue;
      }

      if (!org || org.status !== "active") {
        await admin
          .from("broadcast_sends")
          .update({
            status: "pending",
            claim_expires_at: null,
            attempt_count: Math.max(0, send.attempt_count - 1),
            last_error: "org_inactive",
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.deferred += 1;
        continue;
      }

      // 2. Pre-send re-check of live person, salted email hash, opt-outs & suppression
      let suppressReason: string | null = null;
      let personRow: {
        id: string;
        email: string;
        do_not_contact: boolean;
        bad_email: boolean;
        broadcast_opt_out: boolean;
        unsubscribe_key_version: number;
      } | null = null;

      if (!send.person_id) {
        suppressReason = "person_deleted";
      } else {
        const { data: p } = await admin
          .from("people")
          .select(
            "id, email, do_not_contact, bad_email, broadcast_opt_out, unsubscribe_key_version",
          )
          .eq("id", send.person_id)
          .eq("org_id", send.org_id)
          .maybeSingle();

        if (!p) {
          suppressReason = "person_deleted";
        } else {
          personRow = p;
          const liveHash = computeBroadcastEmailHash(
            send.org_id,
            send.broadcast_id,
            p.email,
          );
          if (liveHash !== send.recipient_email_hash) {
            suppressReason = "email_changed";
          } else if (p.do_not_contact) {
            suppressReason = "do_not_contact";
          } else if (p.bad_email) {
            suppressReason = "bad_email";
          } else if (p.broadcast_opt_out) {
            suppressReason = "broadcast_opt_out";
          } else {
            const { data: sup } = await admin
              .from("email_suppressions")
              .select("email")
              .eq("email", p.email.toLowerCase())
              .maybeSingle();
            if (sup) {
              suppressReason = "email_suppressed";
            }
          }
        }
      }

      if (suppressReason || !personRow) {
        const { data: supRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "suppressed",
            claim_expires_at: null,
            last_error: suppressReason ?? "suppressed",
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (supRow) {
          await incrementBroadcastCounter(
            admin,
            send.org_id,
            send.broadcast_id,
            "suppressed_count",
          );
          summary.suppressed += 1;
        }
        continue;
      }

      if (!fromAddress) {
        const { data: failRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "failed",
            claim_expires_at: null,
            last_error: "missing_from_address",
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (failRow) {
          await incrementBroadcastCounter(
            admin,
            send.org_id,
            send.broadcast_id,
            "failed_count",
          );
          summary.failed += 1;
        }
        continue;
      }

      // 3. Atomic payload freeze (first-writer-wins) + 23h expiry guard
      const targetPerson = personRow;
      const resolvedFrom = fromAddress;
      const unsubscribeUrl = buildBroadcastUnsubscribeUrl(
        env.APP_BASE_URL,
        targetPerson.id,
        targetPerson.unsubscribe_key_version,
        env.tokenSecrets,
      );

      const freeze = await freezeOrLoadQueuePayload({
        admin,
        table: "broadcast_sends",
        id: send.id,
        existingPayload: send.rendered_payload,
        existingFrozenAt: send.payload_frozen_at,
        buildPayload: () =>
          renderBroadcastEmail({
            from: resolvedFrom,
            to: targetPerson.email,
            replyTo: orgSettings?.contact_email ?? null,
            orgName: org.name,
            brandColor: org.brand_color,
            subject: broadcast.subject,
            previewText: broadcast.preview_text,
            bodyMarkdown: broadcast.body_markdown,
            ctaLabel: broadcast.cta_label,
            ctaUrl: broadcast.cta_url,
            paidForBy: orgSettings?.paid_for_by ?? null,
            mailingAddress: orgSettings?.mailing_address ?? null,
            unsubscribeUrl,
            isTest: false,
            tags: [{ name: "broadcast_send_id", value: send.id }],
          }),
      });

      if (freeze.status === "expired") {
        const { data: unkRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "unknown",
            claim_expires_at: null,
            last_error: "idempotency_window_expired",
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (unkRow) {
          await incrementBroadcastCounter(
            admin,
            send.org_id,
            send.broadcast_id,
            "unknown_count",
          );
          summary.unknown += 1;
        }
        continue;
      }

      if (freeze.status === "error") {
        const { data: failRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "failed",
            claim_expires_at: null,
            last_error: "payload_freeze_error",
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (failRow) {
          await incrementBroadcastCounter(
            admin,
            send.org_id,
            send.broadcast_id,
            "failed_count",
          );
          summary.failed += 1;
        }
        continue;
      }

      // 4. Recheck operational org lifecycle right before provider call.
      const { data: liveOrg } = await admin
        .from("orgs")
        .select("status, paused_at, suspended_at, deleted_at")
        .eq("id", send.org_id)
        .maybeSingle();
      if (
        !liveOrg ||
        liveOrg.status !== "active" ||
        liveOrg.paused_at !== null ||
        liveOrg.suspended_at !== null ||
        liveOrg.deleted_at !== null
      ) {
        await admin
          .from("broadcast_sends")
          .update({
            status: "cancelled",
            claim_expires_at: null,
            last_error: "org_not_operational",
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.cancelled += 1;
        continue;
      }

      // 5. Reserve durable global/org broadcast quota before contacting provider.
      const { data: qRes } = await admin.rpc("reserve_email_quota_for_outbox", {
        p_org_id: send.org_id,
        p_outbox_id: send.id,
        p_email_class: "broadcast",
      });
      if ((qRes as { allowed?: boolean } | null)?.allowed !== true) {
        await admin
          .from("broadcast_sends")
          .update({
            status: "pending",
            claim_expires_at: null,
            attempt_count: Math.max(0, send.attempt_count - 1),
            next_attempt_at: new Date(Date.now() + 3600_000).toISOString(),
            last_error: "quota_deferred",
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.deferred += 1;
        continue;
      }

      // 6. Send via Resend with Idempotency-Key: broadcast-send:<id>
      const sendRes = await sendSingleEmail({
        email: freeze.payload,
        idempotencyKey: `broadcast-send:${send.id}`,
        apiKey: options.apiKey,
        timeoutMs: options.timeoutMs,
      });

      if (sendRes.ok) {
        await admin.rpc("finalize_email_quota_reservation", {
          p_outbox_id: send.id,
          p_outcome: "sent",
        });
        const { data: sentRow } = await admin
          .from("broadcast_sends")
          .update({
            status: "sent",
            sent_at: new Date().toISOString(),
            provider_message_id: sendRes.messageId,
            claim_expires_at: null,
            last_error: null,
          })
          .eq("id", send.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();
        if (sentRow) {
          await incrementBroadcastCounter(
            admin,
            send.org_id,
            send.broadcast_id,
            "sent_count",
          );
          summary.sent += 1;
        }
        continue;
      }

      // 429 rate limit: restore attempt_count & reschedule using Retry-After
      if (sendRes.statusCode === 429) {
        const delayMs = Math.max(
          1000,
          computeBoundedRetryDelayMs(sendRes.retryAfterSeconds, maxRetryDelayMs),
        );
        await admin
          .from("broadcast_sends")
          .update({
            status: "pending",
            claim_expires_at: null,
            attempt_count: Math.max(0, send.attempt_count - 1),
            next_attempt_at: new Date(Date.now() + delayMs).toISOString(),
            last_error: "rate_limited",
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.deferred += 1;
        continue;
      }

      // Transient error with attempts remaining: schedule retry
      if (sendRes.indeterminate && send.attempt_count < MAX_BROADCAST_ATTEMPTS) {
        const backoffMs = 30_000 * 2 ** Math.max(0, send.attempt_count - 1);
        await admin
          .from("broadcast_sends")
          .update({
            status: "pending",
            claim_expires_at: null,
            next_attempt_at: new Date(Date.now() + backoffMs).toISOString(),
            last_error: "transient_error",
          })
          .eq("id", send.id)
          .eq("status", "processing");
        summary.deferred += 1;
        continue;
      }

      // Terminal failure / exhausted indeterminate
      const terminalStatus = sendRes.indeterminate ? "unknown" : "failed";
      const counterCol: CounterColumn = sendRes.indeterminate
        ? "unknown_count"
        : "failed_count";
      const lastErrorCode = sendRes.indeterminate
        ? "indeterminate_provider_error"
        : "provider_rejected";

      const { data: termRow } = await admin
        .from("broadcast_sends")
        .update({
          status: terminalStatus,
          claim_expires_at: null,
          last_error: lastErrorCode,
        })
        .eq("id", send.id)
        .eq("status", "processing")
        .select("id")
        .maybeSingle();

      if (termRow) {
        await incrementBroadcastCounter(
          admin,
          send.org_id,
          send.broadcast_id,
          counterCol,
        );
        if (sendRes.indeterminate) {
          summary.unknown += 1;
        } else {
          summary.failed += 1;
        }
      }

      logger.error("Broadcast send failed", {
        broadcast_id: send.broadcast_id,
        send_id: send.id,
        status: terminalStatus,
        http_status: sendRes.statusCode ?? null,
        err: scrubPiiString(sendRes.error),
      });
    }

    if (summary.budgetExceeded || rows.length < batchSize) {
      break;
    }
  }

  for (const broadcastId of touchedBroadcastIds) {
    const { error: doneErr } = await admin.rpc(
      "complete_broadcast_email_if_done",
      { p_broadcast_id: broadcastId },
    );
    if (doneErr) {
      logger.error("complete_broadcast_email_if_done RPC failed", {
        broadcast_id: broadcastId,
        code: doneErr.code,
      });
    }
  }

  return summary;
}
