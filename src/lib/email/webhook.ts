import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes

export interface WebhookSignatureHeaders {
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
}

export interface VerifyWebhookParams {
  rawBody: string;
  headers: WebhookSignatureHeaders;
  secret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

export interface VerifyWebhookResult {
  valid: boolean;
  reason?: string;
}

function decodeSvixSecret(secret: string): Buffer | null {
  const trimmed = secret.trim();
  if (!trimmed) {
    return null;
  }
  const base64Part = trimmed.startsWith("whsec_")
    ? trimmed.slice("whsec_".length)
    : trimmed;
  if (!base64Part) {
    return null;
  }
  const key = Buffer.from(base64Part, "base64");
  return key.length > 0 ? key : null;
}

export function verifyResendWebhookSignature(
  params: VerifyWebhookParams,
): VerifyWebhookResult {
  const svixId = params.headers.svixId?.trim() ?? "";
  const svixTimestamp = params.headers.svixTimestamp?.trim() ?? "";
  const svixSignature = params.headers.svixSignature?.trim() ?? "";

  if (!svixId || !svixTimestamp || !svixSignature) {
    return { valid: false, reason: "missing_svix_headers" };
  }

  if (!/^\d+$/.test(svixTimestamp)) {
    return { valid: false, reason: "invalid_timestamp" };
  }

  const timestampSec = Number.parseInt(svixTimestamp, 10);
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance =
    params.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;

  if (Math.abs(nowSec - timestampSec) > tolerance) {
    return { valid: false, reason: "timestamp_out_of_tolerance" };
  }

  const secretKey = decodeSvixSecret(params.secret);
  if (!secretKey) {
    return { valid: false, reason: "invalid_webhook_secret" };
  }

  const signedContent = `${svixId}.${svixTimestamp}.${params.rawBody}`;
  const expectedBase64 = createHmac("sha256", secretKey)
    .update(signedContent, "utf8")
    .digest("base64");
  const expectedBuf = Buffer.from(expectedBase64, "utf8");

  const candidates = svixSignature.split(/\s+/).filter(Boolean);
  for (const candidate of candidates) {
    if (!candidate.startsWith("v1,")) {
      continue;
    }
    const provided = candidate.slice(3);
    const providedBuf = Buffer.from(provided, "utf8");
    if (
      providedBuf.length === expectedBuf.length &&
      timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return { valid: true };
    }
  }

  return { valid: false, reason: "signature_mismatch" };
}

export type SuppressionReason = "hard_bounce" | "complaint";

export interface EmailSuppressionEntry {
  email: string;
  reason: SuppressionReason;
}

function collectEmailsFromData(data: Record<string, unknown>): string[] {
  const results: string[] = [];
  if (typeof data.email === "string") {
    results.push(data.email);
  }
  if (typeof data.to === "string") {
    results.push(data.to);
  } else if (Array.isArray(data.to)) {
    for (const entry of data.to) {
      if (typeof entry === "string") {
        results.push(entry);
      }
    }
  }

  return [
    ...new Set(
      results
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 0 && e.includes("@")),
    ),
  ];
}

export function extractSuppressionsFromWebhookEvent(
  payload: unknown,
): EmailSuppressionEntry[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const event = payload as Record<string, unknown>;
  const type = typeof event.type === "string" ? event.type : "";
  const data =
    event.data && typeof event.data === "object" && !Array.isArray(event.data)
      ? (event.data as Record<string, unknown>)
      : null;

  if (!data) {
    return [];
  }

  if (type === "email.complained") {
    return collectEmailsFromData(data).map((email) => ({
      email,
      reason: "complaint",
    }));
  }

  if (type === "email.bounced") {
    const bounce =
      data.bounce &&
      typeof data.bounce === "object" &&
      !Array.isArray(data.bounce)
        ? (data.bounce as Record<string, unknown>)
        : null;
    const bounceType =
      typeof bounce?.type === "string" ? bounce.type.trim().toLowerCase() : "";

    // Ignore soft/transient bounces; suppress Permanent or unspecified bounces.
    if (bounceType === "transient") {
      return [];
    }

    return collectEmailsFromData(data).map((email) => ({
      email,
      reason: "hard_bounce",
    }));
  }

  return [];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BroadcastWebhookAttribution {
  eventType: SuppressionReason;
  providerMessageId: string | null;
  broadcastSendId: string | null;
}

function extractTagValue(
  tags: unknown,
  targetName: string,
): string | null {
  if (!tags) return null;
  if (Array.isArray(tags)) {
    for (const entry of tags) {
      if (
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        (entry as Record<string, unknown>).name === targetName &&
        typeof (entry as Record<string, unknown>).value === "string"
      ) {
        const val = ((entry as Record<string, unknown>).value as string).trim();
        return val.length > 0 ? val : null;
      }
    }
    return null;
  }
  if (typeof tags === "object") {
    const val = (tags as Record<string, unknown>)[targetName];
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

export function extractBroadcastAttributionFromWebhookEvent(
  payload: unknown,
): BroadcastWebhookAttribution | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const event = payload as Record<string, unknown>;
  const type = typeof event.type === "string" ? event.type : "";
  const data =
    event.data && typeof event.data === "object" && !Array.isArray(event.data)
      ? (event.data as Record<string, unknown>)
      : null;

  if (!data) {
    return null;
  }

  let eventType: SuppressionReason | null = null;
  if (type === "email.complained") {
    eventType = "complaint";
  } else if (type === "email.bounced") {
    const bounce =
      data.bounce &&
      typeof data.bounce === "object" &&
      !Array.isArray(data.bounce)
        ? (data.bounce as Record<string, unknown>)
        : null;
    const bounceType =
      typeof bounce?.type === "string" ? bounce.type.trim().toLowerCase() : "";
    if (bounceType !== "transient") {
      eventType = "hard_bounce";
    }
  }

  if (!eventType) {
    return null;
  }

  const rawMsgId =
    typeof data.email_id === "string"
      ? data.email_id
      : typeof data.id === "string"
        ? data.id
        : "";
  const providerMessageId = rawMsgId.trim() || null;

  const rawSendId = extractTagValue(data.tags, "broadcast_send_id");
  const broadcastSendId =
    rawSendId && UUID_RE.test(rawSendId) ? rawSendId : null;

  if (!providerMessageId && !broadcastSendId) {
    return null;
  }

  return { eventType, providerMessageId, broadcastSendId };
}
