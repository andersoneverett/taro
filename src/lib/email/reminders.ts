import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import {
  computeBoundedRetryDelayMs,
  freezeOrLoadQueuePayload,
  isFrozenPayloadExpired,
} from "@/lib/email/payload-freeze";
import {
  buildReminderBatchIdempotencyKey,
  getFromAddress,
  MAX_RESEND_BATCH_SIZE,
  sendBatchEmails,
  type ResendEmailInput,
} from "@/lib/email/resend";
import {
  mapReminderKindToTemplateKey,
  type CustomEmailTemplate,
} from "@/lib/email/template-renderer";
import {
  buildManageUrl,
  buildReminderEmailContent,
  buildUnsubscribeUrl,
  type ReminderKind,
} from "@/lib/email/templates";

export const REMINDER_BATCH_CHUNK_SIZE = MAX_RESEND_BATCH_SIZE; // 100
export const MAX_REMINDER_ATTEMPTS = 3;
export const DEFAULT_REMINDER_BATCH_SIZE = 200;
export const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;

interface ClaimedReminderRow {
  id: string;
  org_id: string;
  rsvp_id: string;
  shift_starts_at: string;
  channel: string;
  kind: string;
  attempt_count: number;
  claim_expires_at: string;
}

interface ReminderFreezeState {
  id: string;
  rendered_payload: Json | null;
  payload_frozen_at: string | null;
  batch_key: string | null;
  batch_position: number | null;
}

interface PreparedReminder {
  reminder: ClaimedReminderRow;
  kind: ReminderKind;
  email: ResendEmailInput;
  existingPayload: Json | null;
  existingFrozenAt: string | null;
}

interface BatchToSend {
  batchKey: string;
  items: PreparedReminder[];
}

export interface ProcessRemindersOptions {
  apiKey?: string;
  timeoutMs?: number;
  maxRetryDelayMs?: number;
}

export interface ProcessRemindersSummary {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  suppressed: number;
  chunks: number;
}

function isReminderKind(value: string): value is ReminderKind {
  return value === "24h" || value === "2h";
}

function uniqueStrings(values: ReadonlyArray<string>): string[] {
  return [...new Set(values)];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidEmailInput(value: unknown): value is ResendEmailInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.from === "string" &&
    typeof obj.to === "string" &&
    typeof obj.subject === "string" &&
    typeof obj.html === "string" &&
    typeof obj.text === "string"
  );
}

async function sendPreparedBatch(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  batch: BatchToSend;
  options: ProcessRemindersOptions;
  summary: ProcessRemindersSummary;
}): Promise<void> {
  const { admin, batch, options, summary } = params;
  summary.chunks += 1;

  const result = await sendBatchEmails({
    emails: batch.items.map((item) => item.email),
    idempotencyKey: batch.batchKey,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs,
  });

  const nowIso = new Date().toISOString();
  if (result.ok) {
    // Always transition status = 'sent' BEFORE inserting into notification_log.
    await Promise.all(
      batch.items.map((item, idx) =>
        admin
          .from("reminder_sends")
          .update({
            status: "sent",
            sent_at: nowIso,
            provider_message_id: result.messageIds[idx] ?? null,
            last_error: null,
          })
          .eq("id", item.reminder.id),
      ),
    );
    const logRows = batch.items.map((item, idx) => ({
      org_id: item.reminder.org_id,
      rsvp_id: item.reminder.rsvp_id,
      channel: "email" as const,
      kind: item.kind,
      provider_message_id: result.messageIds[idx] ?? null,
    }));
    await admin.from("notification_log").insert(logRows);
    summary.sent += batch.items.length;
    return;
  }

  const sanitizedError = scrubPiiString(result.error).slice(0, 500);

  // On HTTP 429, honor bounded Retry-After and release claims without burning attempts.
  if (result.statusCode === 429) {
    const delayMs = computeBoundedRetryDelayMs(
      result.retryAfterSeconds,
      options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS,
    );
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    await Promise.all(
      batch.items.map((item) =>
        admin
          .from("reminder_sends")
          .update({
            status: "failed",
            attempt_count: Math.max(0, item.reminder.attempt_count - 1),
            last_error: sanitizedError,
            claim_expires_at: nowIso,
          })
          .eq("id", item.reminder.id),
      ),
    );
    summary.failed += batch.items.length;
    return;
  }

  await Promise.all(
    batch.items.map(async (item) => {
      const nextStatus: "failed" | "unknown" =
        result.indeterminate &&
        item.reminder.attempt_count >= MAX_REMINDER_ATTEMPTS
          ? "unknown"
          : "failed";

      await admin
        .from("reminder_sends")
        .update({
          status: nextStatus,
          last_error: sanitizedError,
          claim_expires_at: nowIso,
        })
        .eq("id", item.reminder.id);

      summary[nextStatus] += 1;
      if (nextStatus === "unknown") {
        logger.error("Reminder delivery indeterminate after max attempts", {
          reminder_id: item.reminder.id,
          org_id: item.reminder.org_id,
          kind: item.kind,
          attempt_count: item.reminder.attempt_count,
          status_code: result.statusCode,
        });
      }
    }),
  );
}

export async function processDueReminders(
  batchSize = DEFAULT_REMINDER_BATCH_SIZE,
  options: ProcessRemindersOptions = {},
): Promise<ProcessRemindersSummary> {
  const summary: ProcessRemindersSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
    chunks: 0,
  };

  const admin = createSupabaseAdminClient();
  const env = getServerEnv();

  const { data: claimedRows, error } = await admin.rpc("claim_due_reminders", {
    p_batch_size: batchSize,
  });

  if (error) {
    logger.error("claim_due_reminders RPC failed", { code: error.code });
    return summary;
  }
  if (!claimedRows || claimedRows.length === 0) {
    return summary;
  }

  summary.claimed = claimedRows.length;

  // Batch-load freeze state & batch_key metadata for all claimed rows.
  const claimedIds = claimedRows.map((r) => r.id);
  const { data: freezeRows, error: freezeErr } = await admin
    .from("reminder_sends")
    .select("id, rendered_payload, payload_frozen_at, batch_key, batch_position")
    .in("id", claimedIds);

  if (freezeErr) {
    logger.error("Failed to load reminder_sends freeze state", {
      code: freezeErr.code,
    });
  }
  const freezeMap = new Map<string, ReminderFreezeState>(
    (freezeRows ?? []).map((r) => [r.id, r]),
  );

  // Split into reclaimed frozen batch_key groups vs fresh rows.
  const reclaimedGroups = new Map<
    string,
    Array<{ row: ClaimedReminderRow; freeze: ReminderFreezeState }>
  >();
  const freshRows: ClaimedReminderRow[] = [];

  for (const row of claimedRows) {
    const freeze = freezeMap.get(row.id);
    if (freeze?.batch_key && freeze.payload_frozen_at) {
      const list = reclaimedGroups.get(freeze.batch_key) ?? [];
      list.push({ row, freeze });
      reclaimedGroups.set(freeze.batch_key, list);
    } else {
      freshRows.push(row);
    }
  }

  // -------------------------------------------------------------------------
  // 1. Reclaimed frozen batch_key groups — keep batch payload byte-identical.
  //    If a reclaimed group is incomplete vs stored batch_key members, defer
  //    (without burning an attempt) or mark unknown if missing member is terminal.
  // -------------------------------------------------------------------------
  if (reclaimedGroups.size > 0) {
    const batchKeys = [...reclaimedGroups.keys()];
    const { data: allStoredMembers } = await admin
      .from("reminder_sends")
      .select("id, batch_key, batch_position, status, attempt_count, payload_frozen_at")
      .in("batch_key", batchKeys);

    const storedByBatchKey = new Map<
      string,
      Array<{
        id: string;
        batch_key: string | null;
        batch_position: number | null;
        status: string;
        attempt_count: number;
        payload_frozen_at: string | null;
      }>
    >();
    for (const member of allStoredMembers ?? []) {
      if (!member.batch_key) continue;
      const list = storedByBatchKey.get(member.batch_key) ?? [];
      list.push(member);
      storedByBatchKey.set(member.batch_key, list);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    for (const [batchKey, group] of reclaimedGroups.entries()) {
      const storedMembers = storedByBatchKey.get(batchKey) ?? [];
      const claimedIdSet = new Set(group.map((g) => g.row.id));

      // Check 23h idempotency cutoff across the batch.
      const anyExpired = storedMembers.some(
        (m) => m.payload_frozen_at && isFrozenPayloadExpired(m.payload_frozen_at, nowMs),
      ) || group.some(
        (g) => g.freeze.payload_frozen_at && isFrozenPayloadExpired(g.freeze.payload_frozen_at, nowMs),
      );

      if (anyExpired) {
        await Promise.all(
          group.map((g) =>
            admin
              .from("reminder_sends")
              .update({
                status: "unknown",
                last_error: "idempotency_window_expired",
                claim_expires_at: nowIso,
              })
              .eq("id", g.row.id),
          ),
        );
        summary.unknown += group.length;
        logger.error("Reminder batch exceeded 23h idempotency cutoff", {
          batch_size: group.length,
        });
        continue;
      }

      // Incomplete reclaimed batch_key group: NEVER send a smaller chunk under the same batch_key.
      const missingMembers = storedMembers.filter((m) => !claimedIdSet.has(m.id));
      if (missingMembers.length > 0) {
        const hasTerminalMissing = missingMembers.some(
          (m) =>
            m.status === "sent" ||
            m.status === "unknown" ||
            (m.status === "failed" && m.attempt_count >= MAX_REMINDER_ATTEMPTS),
        );

        if (hasTerminalMissing) {
          await Promise.all(
            group.map((g) =>
              admin
                .from("reminder_sends")
                .update({
                  status: "unknown",
                  last_error: "idempotency_batch_incomplete",
                  claim_expires_at: nowIso,
                })
                .eq("id", g.row.id),
            ),
          );
          summary.unknown += group.length;
          logger.error(
            "Reclaimed reminder batch incomplete with terminal missing member",
            {
              claimed_count: group.length,
              stored_count: storedMembers.length,
            },
          );
        } else {
          // Missing member is still retryable/in-flight or exceeded batchSize: release cleanly without burning an attempt.
          await Promise.all(
            group.map((g) =>
              admin
                .from("reminder_sends")
                .update({
                  status: "failed",
                  attempt_count: Math.max(0, g.row.attempt_count - 1),
                  claim_expires_at: nowIso,
                  last_error: "deferred_incomplete_batch",
                })
                .eq("id", g.row.id),
            ),
          );
          summary.failed += group.length;
        }
        continue;
      }

      // Complete batch: sort by original batch_position ASC, id ASC and resend frozen payloads verbatim.
      const ordered = [...group].sort((a, b) => {
        const posA = a.freeze.batch_position ?? 0;
        const posB = b.freeze.batch_position ?? 0;
        if (posA !== posB) return posA - posB;
        return a.row.id.localeCompare(b.row.id);
      });

      const items: PreparedReminder[] = [];
      let corrupt = false;
      for (const entry of ordered) {
        if (
          !isReminderKind(entry.row.kind) ||
          !isValidEmailInput(entry.freeze.rendered_payload)
        ) {
          corrupt = true;
          break;
        }
        items.push({
          reminder: entry.row,
          kind: entry.row.kind,
          email: entry.freeze.rendered_payload,
          existingPayload: entry.freeze.rendered_payload,
          existingFrozenAt: entry.freeze.payload_frozen_at,
        });
      }

      if (corrupt) {
        await Promise.all(
          group.map((g) =>
            admin
              .from("reminder_sends")
              .update({
                status: "failed",
                last_error: "frozen_payload_corrupt",
                claim_expires_at: nowIso,
              })
              .eq("id", g.row.id),
          ),
        );
        summary.failed += group.length;
        continue;
      }

      await sendPreparedBatch({
        admin,
        batch: { batchKey, items },
        options,
        summary,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. Fresh rows — batch-load templates & metadata, chunk <= 100, assign
  //    deterministic batch_key + batch_position & atomically freeze before send.
  // -------------------------------------------------------------------------
  if (freshRows.length === 0) {
    return summary;
  }

  const rsvpIds = uniqueStrings(freshRows.map((r) => r.rsvp_id));
  const { data: rsvps } = await admin
    .from("rsvps")
    .select("id, org_id, event_id, shift_id, person_id, status")
    .in("id", rsvpIds);

  const rsvpMap = new Map((rsvps ?? []).map((r) => [r.id, r]));
  const shiftIds = uniqueStrings((rsvps ?? []).map((r) => r.shift_id));
  const eventIds = uniqueStrings((rsvps ?? []).map((r) => r.event_id));
  const orgIds = uniqueStrings((rsvps ?? []).map((r) => r.org_id));
  const personIds = uniqueStrings((rsvps ?? []).map((r) => r.person_id));

  const [
    { data: shifts },
    { data: events },
    { data: orgs },
    { data: orgSettings },
    { data: people },
    { data: manageTokens },
    templateQueryResult,
  ] = await Promise.all([
    shiftIds.length > 0
      ? admin
          .from("shifts")
          .select("id, org_id, event_id, starts_at, ends_at, status")
          .in("id", shiftIds)
      : Promise.resolve({ data: [] }),
    eventIds.length > 0
      ? admin
          .from("events")
          .select(
            "id, org_id, title, address_text, status, event_private_details(join_url)",
          )
          .in("id", eventIds)
      : Promise.resolve({ data: [] }),
    orgIds.length > 0
      ? admin
          .from("orgs")
          .select("id, name, timezone, brand_color, status")
          .in("id", orgIds)
      : Promise.resolve({ data: [] }),
    orgIds.length > 0
      ? admin
          .from("org_private_settings")
          .select("org_id, contact_email")
          .in("org_id", orgIds)
      : Promise.resolve({ data: [] }),
    personIds.length > 0
      ? admin
          .from("people")
          .select(
            "id, org_id, first_name, email, reminders_opt_out, do_not_contact, bad_email, unsubscribe_key_version",
          )
          .in("id", personIds)
      : Promise.resolve({ data: [] }),
    eventIds.length > 0 && personIds.length > 0
      ? admin
          .from("event_manage_tokens")
          .select("id, org_id, event_id, person_id, key_version, created_at")
          .in("event_id", eventIds)
          .in("person_id", personIds)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] }),
    orgIds.length > 0
      ? admin
          .from("org_email_templates")
          .select("org_id, template_key, subject_template, body_template")
          .in("template_key", ["reminder_24h", "reminder_2h"])
          .in("org_id", orgIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const templateMap = new Map<string, CustomEmailTemplate>();
  if (templateQueryResult.error) {
    logger.error(
      "Failed to load org_email_templates for reminders; falling back to defaults",
      { code: templateQueryResult.error.code },
    );
  } else {
    for (const tpl of templateQueryResult.data ?? []) {
      templateMap.set(`${tpl.org_id}|${tpl.template_key}`, {
        subject_template: tpl.subject_template,
        body_template: tpl.body_template,
      });
    }
  }

  const emails = uniqueStrings((people ?? []).map((p) => p.email.toLowerCase()));
  const { data: suppressions } =
    emails.length > 0
      ? await admin
          .from("email_suppressions")
          .select("email")
          .in("email", emails)
      : { data: [] };

  const suppressedSet = new Set((suppressions ?? []).map((s) => s.email));
  const shiftMap = new Map((shifts ?? []).map((s) => [s.id, s]));
  const eventMap = new Map((events ?? []).map((e) => [e.id, e]));
  const orgMap = new Map((orgs ?? []).map((o) => [o.id, o]));
  const orgSettingsMap = new Map(
    (orgSettings ?? []).map((s) => [s.org_id, s.contact_email]),
  );
  const personMap = new Map((people ?? []).map((p) => [p.id, p]));

  const latestTokenMap = new Map<
    string,
    { id: string; key_version: number }
  >();
  for (const tok of manageTokens ?? []) {
    const key = `${tok.org_id}|${tok.event_id}|${tok.person_id}`;
    if (!latestTokenMap.has(key)) {
      latestTokenMap.set(key, { id: tok.id, key_version: tok.key_version });
    }
  }

  const fromAddress = getFromAddress(env.APP_BASE_URL);
  const prepared: PreparedReminder[] = [];

  for (const row of freshRows) {
    const rsvp = rsvpMap.get(row.rsvp_id);
    const shift = rsvp ? shiftMap.get(rsvp.shift_id) : undefined;
    const event = rsvp ? eventMap.get(rsvp.event_id) : undefined;
    const org = rsvp ? orgMap.get(rsvp.org_id) : undefined;
    const person = rsvp ? personMap.get(rsvp.person_id) : undefined;

    if (
      !rsvp ||
      !shift ||
      !event ||
      !org ||
      !person ||
      !isReminderKind(row.kind) ||
      rsvp.status !== "confirmed" ||
      shift.status !== "active" ||
      event.status !== "published" ||
      org.status !== "active"
    ) {
      await admin
        .from("reminder_sends")
        .update({
          status: "failed",
          attempt_count: MAX_REMINDER_ATTEMPTS,
          last_error: "ineligible_at_send",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const normalizedEmail = person.email.toLowerCase();
    if (
      person.do_not_contact ||
      person.bad_email ||
      person.reminders_opt_out ||
      suppressedSet.has(normalizedEmail)
    ) {
      const suppressionReason = person.do_not_contact
        ? "do_not_contact"
        : person.bad_email
          ? "bad_email"
          : person.reminders_opt_out
            ? "reminders_opt_out"
            : "suppressed";
      await admin
        .from("reminder_sends")
        .update({
          status: "failed",
          attempt_count: MAX_REMINDER_ATTEMPTS,
          last_error: suppressionReason,
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.suppressed += 1;
      continue;
    }

    if (!env.tokenSecrets[String(person.unsubscribe_key_version)]) {
      await admin
        .from("reminder_sends")
        .update({
          status: "failed",
          attempt_count: MAX_REMINDER_ATTEMPTS,
          last_error: "missing_unsubscribe_secret_version",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const unsubscribeUrl = buildUnsubscribeUrl(
      env.APP_BASE_URL,
      person.id,
      person.unsubscribe_key_version,
      env.tokenSecrets,
    );

    const tokenKey = `${rsvp.org_id}|${rsvp.event_id}|${rsvp.person_id}`;
    const latestToken = latestTokenMap.get(tokenKey);
    const manageUrl =
      latestToken && env.tokenSecrets[String(latestToken.key_version)]
        ? buildManageUrl(
            env.APP_BASE_URL,
            latestToken.id,
            latestToken.key_version,
            env.tokenSecrets,
          )
        : null;

    const privateDetails = Array.isArray(event.event_private_details)
      ? event.event_private_details[0]
      : event.event_private_details;

    const templateKey = mapReminderKindToTemplateKey(row.kind);
    const customTemplate =
      templateMap.get(`${rsvp.org_id}|${templateKey}`) ?? null;

    const content = buildReminderEmailContent({
      kind: row.kind,
      orgName: org.name,
      eventTitle: event.title,
      timeZone: org.timezone,
      recipientFirstName: person.first_name,
      startsAt: shift.starts_at,
      endsAt: shift.ends_at,
      addressText: event.address_text,
      joinUrl: privateDetails?.join_url ?? null,
      manageUrl,
      unsubscribeUrl,
      brandColor: org.brand_color,
      customTemplate,
    });

    const contactEmail = orgSettingsMap.get(rsvp.org_id);
    const freeze = freezeMap.get(row.id);

    prepared.push({
      reminder: row,
      kind: row.kind,
      existingPayload: freeze?.rendered_payload ?? null,
      existingFrozenAt: freeze?.payload_frozen_at ?? null,
      email: {
        from: fromAddress,
        to: normalizedEmail,
        subject: content.subject,
        html: content.html,
        text: content.text,
        ...(contactEmail ? { reply_to: contactEmail } : {}),
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
    });
  }

  for (
    let offset = 0;
    offset < prepared.length;
    offset += REMINDER_BATCH_CHUNK_SIZE
  ) {
    const chunk = prepared.slice(offset, offset + REMINDER_BATCH_CHUNK_SIZE);
    const batchKey = buildReminderBatchIdempotencyKey(
      chunk.map((item) => item.reminder.id),
    );

    const frozenItems: PreparedReminder[] = [];
    let abortChunk = false;

    for (let idx = 0; idx < chunk.length; idx += 1) {
      const item = chunk[idx]!;
      const freezeResult = await freezeOrLoadQueuePayload({
        admin,
        table: "reminder_sends",
        id: item.reminder.id,
        existingPayload: item.existingPayload,
        existingFrozenAt: item.existingFrozenAt,
        extraColumnsOnFreeze: {
          batch_key: batchKey,
          batch_position: idx,
        },
        buildPayload: () => item.email,
      });

      if (freezeResult.status === "expired") {
        await admin
          .from("reminder_sends")
          .update({
            status: "unknown",
            last_error: "idempotency_window_expired",
            claim_expires_at: new Date().toISOString(),
          })
          .eq("id", item.reminder.id);
        summary.unknown += 1;
        abortChunk = true;
        break;
      }
      if (freezeResult.status === "error") {
        await admin
          .from("reminder_sends")
          .update({
            status: "failed",
            last_error: scrubPiiString(freezeResult.error).slice(0, 500),
            claim_expires_at: new Date().toISOString(),
          })
          .eq("id", item.reminder.id);
        summary.failed += 1;
        abortChunk = true;
        break;
      }
      if (freezeResult.wasAlreadyFrozen) {
        // Another worker raced and froze this member into a batch; defer cleanly without burning an attempt.
        abortChunk = true;
        break;
      }

      frozenItems.push({
        ...item,
        email: freezeResult.payload,
      });
    }

    if (abortChunk) {
      // Release any already-frozen members of this aborted fresh chunk without burning attempts.
      const nowIso = new Date().toISOString();
      await Promise.all(
        chunk.map((item) =>
          admin
            .from("reminder_sends")
            .update({
              status: "failed",
              attempt_count: Math.max(0, item.reminder.attempt_count - 1),
              claim_expires_at: nowIso,
            })
            .eq("id", item.reminder.id)
            .eq("status", "claimed"),
        ),
      );
      continue;
    }

    await sendPreparedBatch({
      admin,
      batch: { batchKey, items: frozenItems },
      options,
      summary,
    });
  }

  return summary;
}
