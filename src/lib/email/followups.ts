import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import {
  computeBoundedRetryDelayMs,
  freezeOrLoadQueuePayload,
} from "@/lib/email/payload-freeze";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import {
  renderFollowupEmailContent,
  type CustomEmailTemplate,
} from "@/lib/email/template-renderer";
import { buildUnsubscribeUrl, formatShiftWindow } from "@/lib/email/templates";

export const DEFAULT_FOLLOWUP_BATCH_SIZE = 25;
export const MAX_FOLLOWUP_ATTEMPTS = 3;
export const DEFAULT_FOLLOWUP_THROTTLE_MS = 150;
export const DEFAULT_FOLLOWUP_PHASE_BUDGET_MS = 15_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;

export type FollowupKind = "post_shift_thanks" | "missed_shift_reengage";

interface ClaimedFollowupRow {
  id: string;
  org_id: string;
  rsvp_id: string;
  person_id: string;
  event_id: string;
  shift_local_date: string;
  kind: string;
  attempt_count: number;
  claim_expires_at: string;
  rendered_payload: Json | null;
  payload_frozen_at: string | null;
}

export interface ProcessFollowupsOptions {
  apiKey?: string;
  timeoutMs?: number;
  throttleMs?: number;
  phaseBudgetMs?: number;
  maxRetryDelayMs?: number;
}

export interface ProcessFollowupsSummary {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  suppressed: number;
  deleted: number;
  deferred: number;
  budgetExceeded: boolean;
}

function isFollowupKind(value: string): value is FollowupKind {
  return value === "post_shift_thanks" || value === "missed_shift_reengage";
}

function uniqueStrings(values: ReadonlyArray<string>): string[] {
  return [...new Set(values)];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

export async function processDueFollowups(
  batchSize = DEFAULT_FOLLOWUP_BATCH_SIZE,
  options: ProcessFollowupsOptions = {},
): Promise<ProcessFollowupsSummary> {
  const summary: ProcessFollowupsSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
    deleted: 0,
    deferred: 0,
    budgetExceeded: false,
  };

  const startedAt = Date.now();
  const phaseBudgetMs =
    options.phaseBudgetMs ?? DEFAULT_FOLLOWUP_PHASE_BUDGET_MS;
  const throttleMs = options.throttleMs ?? DEFAULT_FOLLOWUP_THROTTLE_MS;
  const maxRetryDelayMs =
    options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  const admin = createSupabaseAdminClient();
  const env = getServerEnv();

  const { data: claimedRows, error } = await admin.rpc("claim_due_followups", {
    p_batch_size: batchSize,
  });

  if (error) {
    logger.error("claim_due_followups RPC failed", { code: error.code });
    throw new Error(`claim_due_followups failed: ${error.code ?? "unknown"}`);
  }
  if (!claimedRows || claimedRows.length === 0) {
    return summary;
  }

  const rows = claimedRows as ClaimedFollowupRow[];
  summary.claimed = rows.length;

  const rsvpIds = uniqueStrings(rows.map((r) => r.rsvp_id));
  const eventIds = uniqueStrings(rows.map((r) => r.event_id));
  const orgIds = uniqueStrings(rows.map((r) => r.org_id));
  const personIds = uniqueStrings(rows.map((r) => r.person_id));

  const [
    { data: rsvps },
    { data: events },
    { data: orgs },
    { data: orgSettings },
    { data: people },
    templateResult,
  ] = await Promise.all([
    admin
      .from("rsvps")
      .select("id, org_id, event_id, shift_id, person_id, status")
      .in("id", rsvpIds),
    admin
      .from("events")
      .select("id, org_id, title, status")
      .in("id", eventIds),
    admin
      .from("orgs")
      .select("id, name, slug, timezone, brand_color, status")
      .in("id", orgIds),
    admin
      .from("org_private_settings")
      .select("org_id, contact_email, post_shift_followups_enabled")
      .in("org_id", orgIds),
    admin
      .from("people")
      .select(
        "id, org_id, first_name, email, reminders_opt_out, do_not_contact, bad_email, unsubscribe_key_version",
      )
      .in("id", personIds),
    admin
      .from("org_email_templates")
      .select("org_id, template_key, subject_template, body_template")
      .in("template_key", ["post_shift_thanks", "missed_shift_reengage"])
      .in("org_id", orgIds),
  ]);

  const templateMap = new Map<string, CustomEmailTemplate>();
  if (templateResult.error) {
    logger.error(
      "Failed to load org_email_templates for followups; falling back to defaults",
      { code: templateResult.error.code },
    );
  } else {
    for (const tpl of templateResult.data ?? []) {
      templateMap.set(`${tpl.org_id}|${tpl.template_key}`, {
        subject_template: tpl.subject_template,
        body_template: tpl.body_template,
      });
    }
  }

  const shiftIds = uniqueStrings((rsvps ?? []).map((r) => r.shift_id));
  const emails = uniqueStrings((people ?? []).map((p) => p.email.toLowerCase()));

  const [{ data: shifts }, { data: suppressions }] = await Promise.all([
    shiftIds.length > 0
      ? admin
          .from("shifts")
          .select("id, org_id, event_id, starts_at, ends_at, status")
          .in("id", shiftIds)
      : Promise.resolve({ data: [] }),
    emails.length > 0
      ? admin.from("email_suppressions").select("email").in("email", emails)
      : Promise.resolve({ data: [] }),
  ]);

  const rsvpMap = new Map((rsvps ?? []).map((r) => [r.id, r]));
  const shiftMap = new Map((shifts ?? []).map((s) => [s.id, s]));
  const eventMap = new Map((events ?? []).map((e) => [e.id, e]));
  const orgMap = new Map((orgs ?? []).map((o) => [o.id, o]));
  const opsMap = new Map((orgSettings ?? []).map((s) => [s.org_id, s]));
  const personMap = new Map((people ?? []).map((p) => [p.id, p]));
  const suppressedSet = new Set((suppressions ?? []).map((s) => s.email));
  const fromAddress = getFromAddress(env.APP_BASE_URL);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;

    // Soft phase time budget: release all remaining unattempted rows without burning attempts.
    if (Date.now() - startedAt >= phaseBudgetMs) {
      const remaining = rows.slice(i);
      const nowIso = new Date().toISOString();
      await Promise.all(
        remaining.map((r) =>
          admin
            .from("followup_sends")
            .update({
              status: "failed",
              attempt_count: Math.max(0, r.attempt_count - 1),
              claim_expires_at: nowIso,
              last_error: "phase_budget_exceeded",
            })
            .eq("id", r.id),
        ),
      );
      summary.deferred += remaining.length;
      summary.budgetExceeded = true;
      break;
    }

    const rsvp = rsvpMap.get(row.rsvp_id);
    const shift = rsvp ? shiftMap.get(rsvp.shift_id) : undefined;
    const event = eventMap.get(row.event_id);
    const org = orgMap.get(row.org_id);
    const ops = opsMap.get(row.org_id);
    const person = personMap.get(row.person_id);

    if (!rsvp || !shift || !event || !org || !person || !isFollowupKind(row.kind)) {
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          attempt_count: MAX_FOLLOWUP_ATTEMPTS,
          last_error: "missing_related_record",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const normalizedEmail = person.email.toLowerCase();

    // Terminal ineligibility (always skip without notification_log).
    if (
      rsvp.status === "cancelled" ||
      person.do_not_contact ||
      person.bad_email ||
      person.reminders_opt_out ||
      suppressedSet.has(normalizedEmail)
    ) {
      const suppressionReason =
        rsvp.status === "cancelled"
          ? "rsvp_cancelled"
          : person.do_not_contact
            ? "do_not_contact"
            : person.bad_email
              ? "bad_email"
              : person.reminders_opt_out
                ? "reminders_opt_out"
                : "suppressed";
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          attempt_count: MAX_FOLLOWUP_ATTEMPTS,
          last_error: suppressionReason,
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.suppressed += 1;
      continue;
    }

    // Transient pause/suspension/revert BEFORE freeze -> delete unsent row cleanly.
    if (
      row.payload_frozen_at === null &&
      (org.status !== "active" ||
        !ops?.post_shift_followups_enabled ||
        rsvp.status === "confirmed" ||
        shift.status !== "active" ||
        event.status !== "published")
    ) {
      await admin.from("followup_sends").delete().eq("id", row.id);
      summary.deleted += 1;
      continue;
    }

    if (
      row.payload_frozen_at === null &&
      !env.tokenSecrets[String(person.unsubscribe_key_version)]
    ) {
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          attempt_count: MAX_FOLLOWUP_ATTEMPTS,
          last_error: "missing_unsubscribe_secret_version",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const freezeResult = await freezeOrLoadQueuePayload({
      admin,
      table: "followup_sends",
      id: row.id,
      existingPayload: row.rendered_payload,
      existingFrozenAt: row.payload_frozen_at,
      buildPayload: () => {
        const unsubscribeUrl = buildUnsubscribeUrl(
          env.APP_BASE_URL,
          person.id,
          person.unsubscribe_key_version,
          env.tokenSecrets,
        );
        const eventsUrl = `${normalizeBaseUrl(env.APP_BASE_URL)}/${org.slug}`;
        const shiftTime = formatShiftWindow(
          shift.starts_at,
          shift.ends_at,
          org.timezone,
        );
        const customTemplate =
          templateMap.get(`${row.org_id}|${row.kind}`) ?? null;

        const content = renderFollowupEmailContent({
          kind: row.kind as FollowupKind,
          orgName: org.name,
          brandColor: org.brand_color,
          eventTitle: event.title,
          shiftTime,
          recipientFirstName: person.first_name,
          eventsUrl,
          unsubscribeUrl,
          customTemplate,
        });

        return {
          from: fromAddress,
          to: normalizedEmail,
          subject: content.subject,
          html: content.html,
          text: content.text,
          ...(ops?.contact_email ? { reply_to: ops.contact_email } : {}),
          headers: {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        };
      },
    });

    if (freezeResult.status === "expired") {
      await admin
        .from("followup_sends")
        .update({
          status: "unknown",
          last_error: "idempotency_window_expired",
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      logger.error("Follow-up delivery exceeded 23h idempotency cutoff", {
        followup_id: row.id,
        org_id: row.org_id,
        kind: row.kind,
      });
      summary.unknown += 1;
      continue;
    }

    if (freezeResult.status === "error") {
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          last_error: scrubPiiString(freezeResult.error).slice(0, 500),
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
      continue;
    }

    const sendResult = await sendSingleEmail({
      idempotencyKey: `followup-${row.id}`,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs,
      email: freezeResult.payload,
    });

    const nowIso = new Date().toISOString();
    if (sendResult.ok) {
      // Always update status = 'sent' BEFORE inserting into notification_log.
      await admin
        .from("followup_sends")
        .update({
          status: "sent",
          sent_at: nowIso,
          provider_message_id: sendResult.messageId,
          last_error: null,
        })
        .eq("id", row.id);

      await admin.from("notification_log").insert({
        org_id: row.org_id,
        rsvp_id: row.rsvp_id,
        channel: "email",
        kind: row.kind as FollowupKind,
        provider_message_id: sendResult.messageId,
      });
      summary.sent += 1;
    } else if (sendResult.statusCode === 429) {
      const remainingBudgetMs = Math.max(
        0,
        phaseBudgetMs - (Date.now() - startedAt),
      );
      const delayMs = Math.min(
        computeBoundedRetryDelayMs(
          sendResult.retryAfterSeconds,
          maxRetryDelayMs,
        ),
        remainingBudgetMs,
      );
      if (delayMs > 0) {
        await sleep(delayMs);
      }
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          attempt_count: Math.max(0, row.attempt_count - 1),
          last_error: scrubPiiString(sendResult.error).slice(0, 500),
          claim_expires_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      summary.failed += 1;
    } else {
      const nextStatus: "failed" | "unknown" =
        sendResult.indeterminate && row.attempt_count >= MAX_FOLLOWUP_ATTEMPTS
          ? "unknown"
          : "failed";

      await admin
        .from("followup_sends")
        .update({
          status: nextStatus,
          last_error: scrubPiiString(sendResult.error).slice(0, 500),
          claim_expires_at: nowIso,
        })
        .eq("id", row.id);

      summary[nextStatus] += 1;
      if (nextStatus === "unknown") {
        logger.error("Follow-up delivery indeterminate after max attempts", {
          followup_id: row.id,
          org_id: row.org_id,
          kind: row.kind,
          attempt_count: row.attempt_count,
          status_code: sendResult.statusCode,
        });
      }
    }

    if (
      throttleMs > 0 &&
      i < rows.length - 1 &&
      Date.now() - startedAt < phaseBudgetMs
    ) {
      await sleep(throttleMs);
    }
  }

  return summary;
}
