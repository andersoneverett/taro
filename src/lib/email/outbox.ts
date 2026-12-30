import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import {
  buildOutboxIcsAttachments,
  type IcsMethod,
  type ShiftIcsPayloadEntry,
} from "@/lib/email/ics";
import {
  computeBoundedRetryDelayMs,
  freezeOrLoadQueuePayload,
} from "@/lib/email/payload-freeze";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import type { CustomEmailTemplate } from "@/lib/email/template-renderer";
import {
  buildJoinWelcomeEmailContent,
  buildManageUrl,
  buildOutboxEmailContent,
  type OutboxKind,
} from "@/lib/email/templates";

export const MAX_OUTBOX_ATTEMPTS = 3;
export const DEFAULT_OUTBOX_BATCH_SIZE = 25;
export const DEFAULT_OUTBOX_THROTTLE_MS = 150;
export const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;

interface ClaimedOutboxRow {
  id: string;
  org_id: string;
  person_id: string;
  event_id: string | null;
  kind: string;
  payload: Json;
  attempt_count: number;
  claim_expires_at: string;
  created_at: string;
}

interface OutboxFreezeState {
  rendered_payload: Json | null;
  payload_frozen_at: string | null;
}

interface ParsedOutboxPayload {
  icsMethod: IcsMethod;
  manageTokenId: string | null;
  shiftId: string | null;
  shiftIds: string[];
  rsvpIds: string[];
  shifts: ShiftIcsPayloadEntry[];
  cancelledShifts: ShiftIcsPayloadEntry[];
}

export interface OutboxDrainOptions {
  apiKey?: string;
  timeoutMs?: number;
  throttleMs?: number;
  maxRetryDelayMs?: number;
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
  const shiftId = typeof obj.shift_id === "string" ? obj.shift_id : null;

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
    shiftId,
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
    value === "event_cancelled" ||
    value === "waitlist_joined" ||
    value === "waitlist_promoted" ||
    value === "join_welcome"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadConfirmTemplatesByOrg(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  rows: ReadonlyArray<ClaimedOutboxRow>,
): Promise<Map<string, CustomEmailTemplate>> {
  const map = new Map<string, CustomEmailTemplate>();
  const confirmOrgIds = [
    ...new Set(rows.filter((r) => r.kind === "confirm").map((r) => r.org_id)),
  ];
  if (confirmOrgIds.length === 0) {
    return map;
  }

  const { data, error } = await admin
    .from("org_email_templates")
    .select("org_id, subject_template, body_template")
    .eq("template_key", "confirm")
    .in("org_id", confirmOrgIds);

  if (error) {
    logger.error(
      "Failed to load org_email_templates for outbox; falling back to defaults",
      { code: error.code },
    );
    return map;
  }

  for (const tpl of data ?? []) {
    map.set(tpl.org_id, {
      subject_template: tpl.subject_template,
      body_template: tpl.body_template,
    });
  }
  return map;
}

async function loadFreezeStates(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  ids: ReadonlyArray<string>,
): Promise<Map<string, OutboxFreezeState>> {
  const map = new Map<string, OutboxFreezeState>();
  if (ids.length === 0) {
    return map;
  }
  const { data, error } = await admin
    .from("email_outbox")
    .select("id, rendered_payload, payload_frozen_at")
    .in("id", [...ids]);

  if (error) {
    logger.error("Failed to load email_outbox freeze state", {
      code: error.code,
    });
    return map;
  }

  for (const row of data ?? []) {
    map.set(row.id, {
      rendered_payload: row.rendered_payload,
      payload_frozen_at: row.payload_frozen_at,
    });
  }
  return map;
}

async function deliverClaimedOutboxRow(
  row: ClaimedOutboxRow,
  freezeState: OutboxFreezeState | undefined,
  confirmTemplateMap: Map<string, CustomEmailTemplate>,
  options: OutboxDrainOptions = {},
): Promise<OutboxRowOutcome> {
  const admin = createSupabaseAdminClient();
  const env = getServerEnv();

  const outboxKind = row.kind;
  if (!isOutboxKind(outboxKind)) {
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

  const parsedPayload = parseOutboxPayload(row.payload);
  const existingFrozenAt = freezeState?.payload_frozen_at ?? null;
  const existingPayload = freezeState?.rendered_payload ?? null;

  // Transactional email ignores reminders_opt_out, but MUST respect global email_suppressions.
  const { data: person } = await admin
    .from("people")
    .select("id, first_name, last_name, email")
    .eq("id", row.person_id)
    .eq("org_id", row.org_id)
    .maybeSingle();

  if (!person) {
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

  // Only load org/event/token when we still need to render & freeze a fresh payload.
  let org: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    brand_color: string;
  } | null = null;
  let orgSettings: { contact_email: string } | null = null;
  let event: {
    id: string;
    title: string;
    address_text: string | null;
    event_private_details:
      | { join_url: string | null }
      | Array<{ join_url: string | null }>
      | null;
  } | null = null;
  let manageUrl: string | null = null;

  if (existingFrozenAt === null) {
    const [{ data: orgRow }, { data: settingsRow }, { data: eventRow }] =
      await Promise.all([
        admin
          .from("orgs")
          .select("id, name, slug, timezone, brand_color")
          .eq("id", row.org_id)
          .maybeSingle(),
        admin
          .from("org_private_settings")
          .select("contact_email")
          .eq("org_id", row.org_id)
          .maybeSingle(),
        row.event_id
          ? admin
              .from("events")
              .select("id, title, address_text, event_private_details(join_url)")
              .eq("id", row.event_id)
              .eq("org_id", row.org_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);

    if (!orgRow || (outboxKind !== "join_welcome" && !eventRow)) {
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

    org = orgRow;
    orgSettings = settingsRow;
    event = eventRow;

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

    if (
      outboxKind === "waitlist_joined" &&
      parsedPayload.shifts.length === 0 &&
      parsedPayload.shiftId
    ) {
      const { data: wlShift } = await admin
        .from("shifts")
        .select("id, sequence, starts_at, ends_at")
        .eq("id", parsedPayload.shiftId)
        .eq("org_id", row.org_id)
        .maybeSingle();

      if (wlShift) {
        parsedPayload.shifts = [
          {
            shift_id: wlShift.id,
            sequence: wlShift.sequence,
            starts_at: wlShift.starts_at,
            ends_at: wlShift.ends_at,
          },
        ];
      }
    }
  }

  const freezeResult = await freezeOrLoadQueuePayload({
    admin,
    table: "email_outbox",
    id: row.id,
    existingPayload,
    existingFrozenAt,
    buildPayload: () => {
      if (outboxKind === "join_welcome") {
        const welcomeContent = buildJoinWelcomeEmailContent({
          orgName: org!.name,
          orgSlug: org!.slug,
          appBaseUrl: env.APP_BASE_URL,
          recipientFirstName: person.first_name,
          brandColor: org!.brand_color,
        });
        return {
          from: getFromAddress(env.APP_BASE_URL),
          to: normalizedEmail,
          subject: welcomeContent.subject,
          html: welcomeContent.html,
          text: welcomeContent.text,
          ...(orgSettings?.contact_email
            ? { reply_to: orgSettings.contact_email }
            : {}),
        };
      }

      const privateDetails = Array.isArray(event!.event_private_details)
        ? event!.event_private_details[0]
        : event!.event_private_details;
      const joinUrl = privateDetails?.join_url ?? null;
      const customTemplate =
        outboxKind === "confirm"
          ? (confirmTemplateMap.get(row.org_id) ?? null)
          : null;

      const content = buildOutboxEmailContent({
        kind: outboxKind,
        orgName: org!.name,
        eventTitle: event!.title,
        timeZone: org!.timezone,
        recipientFirstName: person.first_name,
        addressText:
          outboxKind === "waitlist_joined" ? null : event!.address_text,
        joinUrl: outboxKind === "waitlist_joined" ? null : joinUrl,
        shifts: parsedPayload.shifts,
        cancelledShifts: parsedPayload.cancelledShifts,
        manageUrl,
        brandColor: org!.brand_color,
        customTemplate,
      });

      const attachments =
        outboxKind === "waitlist_joined"
          ? []
          : buildOutboxIcsAttachments({
              kind: outboxKind,
              icsMethod: parsedPayload.icsMethod,
              shifts: parsedPayload.shifts,
              cancelledShifts: parsedPayload.cancelledShifts,
              appBaseUrl: env.APP_BASE_URL,
              eventTitle: event!.title,
              orgName: org!.name,
              location: event!.address_text,
              joinUrl,
              manageUrl,
            });

      return {
        from: getFromAddress(env.APP_BASE_URL),
        to: normalizedEmail,
        subject: content.subject,
        html: content.html,
        text: content.text,
        ...(orgSettings?.contact_email
          ? { reply_to: orgSettings.contact_email }
          : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
    },
  });

  if (freezeResult.status === "expired") {
    await admin
      .from("email_outbox")
      .update({
        status: "unknown",
        last_error: "idempotency_window_expired",
        claim_expires_at: null,
      })
      .eq("id", row.id);
    logger.error("Outbox delivery exceeded 23h idempotency cutoff", {
      outbox_id: row.id,
      org_id: row.org_id,
      kind: row.kind,
    });
    return "unknown";
  }

  if (freezeResult.status === "error") {
    await admin
      .from("email_outbox")
      .update({
        status: "failed",
        last_error: scrubPiiString(freezeResult.error).slice(0, 500),
        claim_expires_at: null,
      })
      .eq("id", row.id);
    return "failed";
  }

  // Recheck canonical operational lifecycle right before provider send (preserving rsvp_cancelled).
  if (outboxKind !== "rsvp_cancelled") {
    const { data: liveOrg } = await admin
      .from("orgs")
      .select("status, paused_at, suspended_at, deleted_at")
      .eq("id", row.org_id)
      .maybeSingle();
    if (
      !liveOrg ||
      liveOrg.status !== "active" ||
      liveOrg.paused_at !== null ||
      liveOrg.suspended_at !== null ||
      liveOrg.deleted_at !== null
    ) {
      await admin
        .from("email_outbox")
        .update({
          status: "cancelled",
          last_error: "org_not_operational",
          claim_expires_at: null,
        })
        .eq("id", row.id);
      return "failed";
    }
  }

  // Reserve durable global/org transactional email quota before contacting provider.
  const { data: quotaRes } = await admin.rpc("reserve_email_quota_for_outbox", {
    p_org_id: row.org_id,
    p_outbox_id: row.id,
    p_email_class: "transactional",
  });
  if ((quotaRes as { allowed?: boolean } | null)?.allowed !== true) {
    await admin
      .from("email_outbox")
      .update({
        status: "pending",
        attempt_count: Math.max(0, row.attempt_count - 1),
        last_error: "quota_deferred",
        claim_expires_at: null,
      })
      .eq("id", row.id);
    return "failed";
  }

  const sendResult = await sendSingleEmail({
    idempotencyKey: `outbox-${row.id}`,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs,
    email: freezeResult.payload,
  });

  if (sendResult.ok) {
    await admin.rpc("finalize_email_quota_reservation", {
      p_outbox_id: row.id,
      p_outcome: "sent",
    });
    // Always transition status = 'sent' BEFORE inserting into notification_log.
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

  // On HTTP 429, honor bounded Retry-After and release claim without burning an attempt.
  if (sendResult.statusCode === 429) {
    const delayMs = computeBoundedRetryDelayMs(
      sendResult.retryAfterSeconds,
      options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS,
    );
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    await admin
      .from("email_outbox")
      .update({
        status: "failed",
        attempt_count: Math.max(0, row.attempt_count - 1),
        last_error: scrubPiiString(sendResult.error).slice(0, 500),
        claim_expires_at: new Date().toISOString(),
      })
      .eq("id", row.id);
    return "failed";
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

  const [freezeStates, confirmTemplates] = await Promise.all([
    loadFreezeStates(
      admin,
      claimedRows.map((r) => r.id),
    ),
    loadConfirmTemplatesByOrg(admin, claimedRows),
  ]);

  const row = claimedRows[0]!;
  summary.claimed = 1;
  const outcome = await deliverClaimedOutboxRow(
    row,
    freezeStates.get(row.id),
    confirmTemplates,
    options,
  );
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

  const [freezeStates, confirmTemplates] = await Promise.all([
    loadFreezeStates(
      admin,
      claimedRows.map((r) => r.id),
    ),
    loadConfirmTemplatesByOrg(admin, claimedRows),
  ]);

  const throttleMs = options.throttleMs ?? DEFAULT_OUTBOX_THROTTLE_MS;
  summary.claimed = claimedRows.length;

  for (let i = 0; i < claimedRows.length; i += 1) {
    const row = claimedRows[i]!;
    const outcome = await deliverClaimedOutboxRow(
      row,
      freezeStates.get(row.id),
      confirmTemplates,
      options,
    );
    summary[outcome] += 1;
    if (throttleMs > 0 && i < claimedRows.length - 1) {
      await sleep(throttleMs);
    }
  }

  return summary;
}
