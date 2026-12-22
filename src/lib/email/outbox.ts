import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import {
  buildOutboxIcsAttachments,
  type IcsMethod,
  type ShiftIcsPayloadEntry,
} from "@/lib/email/ics";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import {
  buildManageUrl,
  buildOutboxEmailContent,
  type OutboxKind,
} from "@/lib/email/templates";

export const MAX_OUTBOX_ATTEMPTS = 3;
export const DEFAULT_OUTBOX_BATCH_SIZE = 25;
export const DEFAULT_OUTBOX_THROTTLE_MS = 25;

interface ClaimedOutboxRow {
  id: string;
  org_id: string;
  person_id: string;
  event_id: string;
  kind: string;
  payload: Json;
  attempt_count: number;
  claim_expires_at: string;
  created_at: string;
}

interface ParsedOutboxPayload {
  icsMethod: IcsMethod;
  manageTokenId: string | null;
  shiftIds: string[];
  rsvpIds: string[];
  shifts: ShiftIcsPayloadEntry[];
  cancelledShifts: ShiftIcsPayloadEntry[];
}

export interface OutboxDrainOptions {
  apiKey?: string;
  timeoutMs?: number;
  throttleMs?: number;
}

export interface OutboxDrainSummary {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  suppressed: number;
}

type OutboxRowOutcome = "sent" | "failed" | "unknown" | "suppressed";

function parseShiftEntry(value: unknown): ShiftIcsPayloadEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.shift_id !== "string" ||
    typeof obj.sequence !== "number" ||
    typeof obj.starts_at !== "string" ||
    typeof obj.ends_at !== "string"
  ) {
    return null;
  }
  return {
    shift_id: obj.shift_id,
    sequence: obj.sequence,
    starts_at: obj.starts_at,
    ends_at: obj.ends_at,
  };
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function parseOutboxPayload(raw: Json): ParsedOutboxPayload {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const icsMethod: IcsMethod =
    obj.ics_method === "CANCEL" ? "CANCEL" : "REQUEST";
  const manageTokenId =
    typeof obj.manage_token_id === "string" ? obj.manage_token_id : null;

  const shifts = Array.isArray(obj.shifts)
    ? obj.shifts
        .map(parseShiftEntry)
        .filter((s): s is ShiftIcsPayloadEntry => s !== null)
    : [];
  const cancelledShifts = Array.isArray(obj.cancelled_shifts)
    ? obj.cancelled_shifts
        .map(parseShiftEntry)
        .filter((s): s is ShiftIcsPayloadEntry => s !== null)
    : [];

  return {
    icsMethod,
    manageTokenId,
    shiftIds: parseStringArray(obj.shift_ids),
    rsvpIds: parseStringArray(obj.rsvp_ids),
    shifts,
    cancelledShifts,
  };
}

function isOutboxKind(value: string): value is OutboxKind {
  return (
    value === "confirm" ||
    value === "confirm_resend" ||
    value === "rsvp_changed" ||
    value === "rsvp_cancelled" ||
    value === "shift_changed" ||
    value === "shift_cancelled" ||
    value === "event_cancelled"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverClaimedOutboxRow(
  row: ClaimedOutboxRow,
  options: OutboxDrainOptions = {},
): Promise<OutboxRowOutcome> {
  const admin = createSupabaseAdminClient();
  const env = getServerEnv();

  const [
    { data: person },
    { data: org },
    { data: orgSettings },
    { data: event },
  ] = await Promise.all([
    admin
      .from("people")
      .select("id, first_name, last_name, email")
      .eq("id", row.person_id)
      .eq("org_id", row.org_id)
      .maybeSingle(),
    admin
      .from("orgs")
      .select("id, name, timezone")
      .eq("id", row.org_id)
      .maybeSingle(),
    admin
      .from("org_private_settings")
      .select("contact_email")
      .eq("org_id", row.org_id)
      .maybeSingle(),
    admin
      .from("events")
      .select("id, title, address_text, event_private_details(join_url)")
      .eq("id", row.event_id)
      .eq("org_id", row.org_id)
      .maybeSingle(),
  ]);

  const outboxKind = row.kind;
  if (!person || !org || !event || !isOutboxKind(outboxKind)) {
    await admin
      .from("email_outbox")
      .update({
        status: "failed",
        attempt_count: MAX_OUTBOX_ATTEMPTS,
        last_error: "missing_related_record",
        claim_expires_at: null,
      })
      .eq("id", row.id);
    return "failed";
  }

  // Transactional email ignores reminders_opt_out, but MUST respect global email_suppressions.
  const normalizedEmail = person.email.toLowerCase();
  const { data: suppression } = await admin
    .from("email_suppressions")
    .select("email")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (suppression) {
    // Terminal skip: do NOT retry in a loop and do NOT insert notification_log.
    await admin
      .from("email_outbox")
      .update({
        status: "failed",
        attempt_count: MAX_OUTBOX_ATTEMPTS,
        last_error: "suppressed",
        claim_expires_at: null,
      })
      .eq("id", row.id);
    return "suppressed";
  }

  const parsedPayload = parseOutboxPayload(row.payload);
  let manageUrl: string | null = null;
  if (parsedPayload.manageTokenId) {
    const { data: tokenRow } = await admin
      .from("event_manage_tokens")
      .select("id, key_version")
      .eq("id", parsedPayload.manageTokenId)
      .eq("org_id", row.org_id)
      .maybeSingle();

    if (tokenRow && env.tokenSecrets[String(tokenRow.key_version)]) {
      manageUrl = buildManageUrl(
        env.APP_BASE_URL,
        tokenRow.id,
        tokenRow.key_version,
        env.tokenSecrets,
      );
    }
  }

  const privateDetails = Array.isArray(event.event_private_details)
    ? event.event_private_details[0]
    : event.event_private_details;
  const joinUrl = privateDetails?.join_url ?? null;

  const content = buildOutboxEmailContent({
    kind: outboxKind,
    orgName: org.name,
    eventTitle: event.title,
    timeZone: org.timezone,
    recipientFirstName: person.first_name,
    addressText: event.address_text,
    joinUrl,
    shifts: parsedPayload.shifts,
    cancelledShifts: parsedPayload.cancelledShifts,
    manageUrl,
  });

  const attachments = buildOutboxIcsAttachments({
    kind: outboxKind,
    icsMethod: parsedPayload.icsMethod,
    shifts: parsedPayload.shifts,
    cancelledShifts: parsedPayload.cancelledShifts,
    appBaseUrl: env.APP_BASE_URL,
    eventTitle: event.title,
    orgName: org.name,
    location: event.address_text,
    joinUrl,
    manageUrl,
  });

  const sendResult = await sendSingleEmail({
    idempotencyKey: `outbox-${row.id}`,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs,
    email: {
      from: getFromAddress(env.APP_BASE_URL),
      to: normalizedEmail,
      subject: content.subject,
      html: content.html,
      text: content.text,
      ...(orgSettings?.contact_email
        ? { reply_to: orgSettings.contact_email }
        : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    },
  });

  if (sendResult.ok) {
    await admin
      .from("email_outbox")
      .update({
        status: "sent",
        sent_at: new Date().toISOString(),
        provider_message_id: sendResult.messageId,
        claim_expires_at: null,
        last_error: null,
      })
      .eq("id", row.id);

    const logRows: Array<{
      org_id: string;
      rsvp_id: string | null;
      channel: "email";
      kind: OutboxKind;
      provider_message_id: string | null;
    }> =
      parsedPayload.rsvpIds.length > 0
        ? parsedPayload.rsvpIds.map((rsvpId) => ({
            org_id: row.org_id,
            rsvp_id: rsvpId,
            channel: "email",
            kind: outboxKind,
            provider_message_id: sendResult.messageId,
          }))
        : [
            {
              org_id: row.org_id,
              rsvp_id: null,
              channel: "email",
              kind: outboxKind,
              provider_message_id: sendResult.messageId,
            },
          ];

    await admin.from("notification_log").insert(logRows);
    return "sent";
  }

  const nextStatus: "failed" | "unknown" =
    sendResult.indeterminate && row.attempt_count >= MAX_OUTBOX_ATTEMPTS
      ? "unknown"
      : "failed";

  await admin
    .from("email_outbox")
    .update({
      status: nextStatus,
      last_error: scrubPiiString(sendResult.error).slice(0, 500),
      claim_expires_at: null,
    })
    .eq("id", row.id);

  if (nextStatus === "unknown") {
    logger.error("Outbox delivery indeterminate after max attempts", {
      outbox_id: row.id,
      org_id: row.org_id,
      kind: row.kind,
      attempt_count: row.attempt_count,
      status_code: sendResult.statusCode,
    });
  }

  return nextStatus;
}

export async function drainSingleOutboxRow(
  outboxId: string,
  options: OutboxDrainOptions = {},
): Promise<OutboxDrainSummary> {
  const summary: OutboxDrainSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
  };

  const admin = createSupabaseAdminClient();
  const { data: claimedRows, error } = await admin.rpc("claim_outbox_row", {
    p_outbox_id: outboxId,
  });

  if (error) {
    logger.error("claim_outbox_row RPC failed", { code: error.code });
    return summary;
  }
  if (!claimedRows || claimedRows.length === 0) {
    return summary;
  }

  const row = claimedRows[0]!;
  summary.claimed = 1;
  const outcome = await deliverClaimedOutboxRow(row, options);
  summary[outcome] += 1;
  return summary;
}

export async function drainOutboxBatch(
  batchSize = DEFAULT_OUTBOX_BATCH_SIZE,
  options: OutboxDrainOptions = {},
): Promise<OutboxDrainSummary> {
  const summary: OutboxDrainSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
  };

  const admin = createSupabaseAdminClient();
  const { data: claimedRows, error } = await admin.rpc("claim_outbox_batch", {
    p_batch_size: batchSize,
  });

  if (error) {
    logger.error("claim_outbox_batch RPC failed", { code: error.code });
    return summary;
  }
  if (!claimedRows || claimedRows.length === 0) {
    return summary;
  }

  const throttleMs = options.throttleMs ?? DEFAULT_OUTBOX_THROTTLE_MS;
  summary.claimed = claimedRows.length;

  for (let i = 0; i < claimedRows.length; i += 1) {
    const row = claimedRows[i]!;
    const outcome = await deliverClaimedOutboxRow(row, options);
    summary[outcome] += 1;
    if (throttleMs > 0 && i < claimedRows.length - 1) {
      await sleep(throttleMs);
    }
  }

  return summary;
}
