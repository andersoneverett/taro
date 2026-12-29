import { createHash } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import type { IcsAttachment } from "@/lib/email/ics";

const RESEND_BASE_URL = "https://api.resend.com";
export const DEFAULT_RESEND_TIMEOUT_MS = 10_000;
export const MAX_RESEND_BATCH_SIZE = 100;

export interface ResendEmailInput {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  headers?: Record<string, string>;
  tags?: Array<{ name: string; value: string }>;
  attachments?: IcsAttachment[];
}

export type ResendSingleResult =
  | { ok: true; messageId: string | null }
  | {
      ok: false;
      indeterminate: boolean;
      error: string;
      statusCode?: number;
      retryAfterSeconds?: number;
    };

export type ResendBatchResult =
  | { ok: true; messageIds: Array<string | null> }
  | {
      ok: false;
      indeterminate: boolean;
      error: string;
      statusCode?: number;
      retryAfterSeconds?: number;
    };

export function parseRetryAfterSeconds(
  headerValue: string | null,
  nowMs: number = Date.now(),
): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaSeconds = Math.ceil((parsedDateMs - nowMs) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : 0;
  }
  return undefined;
}

export class MissingEmailFromAddressError extends Error {
  constructor(
    message = "Email sending is not configured: EMAIL_FROM_ADDRESS must be set to a verified sender address.",
  ) {
    super(message);
    this.name = "MissingEmailFromAddressError";
  }
}

function normalizeConfiguredFromAddress(raw: string | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    return null;
  }
  const angleMatch = trimmed.match(/<([^<>]+)>$/);
  const emailPart = (angleMatch?.[1] ?? trimmed).trim().toLowerCase();
  const atIdx = emailPart.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === emailPart.length - 1) {
    return null;
  }
  const domain = emailPart.slice(atIdx + 1);
  if (
    !domain ||
    !domain.includes(".") ||
    domain === "example.com" ||
    domain.endsWith(".example.com") ||
    domain === "localhost"
  ) {
    return null;
  }
  return trimmed;
}

export function isEmailSenderConfigured(
  explicitFrom?: string | undefined,
): boolean {
  return (
    normalizeConfiguredFromAddress(
      explicitFrom ?? process.env.EMAIL_FROM_ADDRESS,
    ) !== null
  );
}

/**
 * Resolves the verified outgoing From address strictly from EMAIL_FROM_ADDRESS
 * (or an explicit override in tests). Never falls back to noreply@example.com.
 */
export function getFromAddress(
  _appBaseUrl?: string,
  explicitFrom?: string | undefined,
): string {
  const configured = normalizeConfiguredFromAddress(
    explicitFrom ?? process.env.EMAIL_FROM_ADDRESS,
  );
  if (!configured) {
    logger.error("Email sender address is not configured", {
      variable: "EMAIL_FROM_ADDRESS",
    });
    throw new MissingEmailFromAddressError();
  }
  return configured;
}

export function buildReminderBatchIdempotencyKey(
  reminderIds: ReadonlyArray<string>,
): string {
  if (reminderIds.length === 0) {
    throw new Error("Cannot build idempotency key for an empty reminder batch");
  }
  if (reminderIds.length === 1) {
    return `reminder-${reminderIds[0]}`;
  }
  const digest = createHash("sha256")
    .update([...reminderIds].sort().join(","), "utf8")
    .digest("hex");
  return `reminder-batch-${digest}`;
}

function isIndeterminateStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const cleaned = scrubPiiString(text).trim();
    return cleaned ? cleaned.slice(0, 300) : `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

export async function sendSingleEmail(params: {
  email: ResendEmailInput;
  idempotencyKey: string;
  apiKey?: string;
  timeoutMs?: number;
}): Promise<ResendSingleResult> {
  const apiKey = params.apiKey ?? getServerEnv().RESEND_API_KEY;
  const timeoutMs = params.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetch(`${RESEND_BASE_URL}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify(params.email),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message =
      err instanceof Error ? scrubPiiString(err.message) : "Network error";
    return { ok: false, indeterminate: true, error: message };
  }

  if (!response.ok) {
    const errorText = await readErrorBody(response);
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers.get("retry-after"))
        : undefined;
    return {
      ok: false,
      indeterminate: isIndeterminateStatus(response.status),
      statusCode: response.status,
      error: errorText,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }

  try {
    const data = (await response.json()) as { id?: unknown };
    return {
      ok: true,
      messageId: typeof data.id === "string" ? data.id : null,
    };
  } catch {
    // 2xx accepted by Resend even if body parse failed.
    return { ok: true, messageId: null };
  }
}

export async function sendBatchEmails(params: {
  emails: ReadonlyArray<ResendEmailInput>;
  idempotencyKey: string;
  apiKey?: string;
  timeoutMs?: number;
}): Promise<ResendBatchResult> {
  if (
    params.emails.length === 0 ||
    params.emails.length > MAX_RESEND_BATCH_SIZE
  ) {
    throw new Error(
      `Resend batch size must be between 1 and ${MAX_RESEND_BATCH_SIZE}`,
    );
  }

  const apiKey = params.apiKey ?? getServerEnv().RESEND_API_KEY;
  const timeoutMs = params.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS;

  // Defense in depth: batch reminder emails are strictly attachment-free.
  const payload = params.emails.map((email) => ({
    from: email.from,
    to: email.to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    ...(email.reply_to ? { reply_to: email.reply_to } : {}),
    ...(email.headers ? { headers: email.headers } : {}),
  }));

  let response: Response;
  try {
    response = await fetch(`${RESEND_BASE_URL}/emails/batch`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message =
      err instanceof Error ? scrubPiiString(err.message) : "Network error";
    return { ok: false, indeterminate: true, error: message };
  }

  if (!response.ok) {
    const errorText = await readErrorBody(response);
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers.get("retry-after"))
        : undefined;
    return {
      ok: false,
      indeterminate: isIndeterminateStatus(response.status),
      statusCode: response.status,
      error: errorText,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }

  try {
    const body = (await response.json()) as {
      data?: Array<{ id?: unknown }>;
    };
    const items = Array.isArray(body.data) ? body.data : [];
    const messageIds = params.emails.map((_, idx) => {
      const id = items[idx]?.id;
      return typeof id === "string" ? id : null;
    });
    return { ok: true, messageIds };
  } catch {
    return { ok: true, messageIds: params.emails.map(() => null) };
  }
}
