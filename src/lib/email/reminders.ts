import { getServerEnv } from "@/lib/env";
import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  buildReminderBatchIdempotencyKey,
  getFromAddress,
  MAX_RESEND_BATCH_SIZE,
  sendBatchEmails,
  type ResendEmailInput,
} from "@/lib/email/resend";
import {
  buildManageUrl,
  buildReminderEmailContent,
  buildUnsubscribeUrl,
  type ReminderKind,
} from "@/lib/email/templates";

export const REMINDER_BATCH_CHUNK_SIZE = MAX_RESEND_BATCH_SIZE; // 100
export const MAX_REMINDER_ATTEMPTS = 3;
export const DEFAULT_REMINDER_BATCH_SIZE = 200;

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

interface PreparedReminder {
  reminder: ClaimedReminderRow;
  kind: ReminderKind;
  email: ResendEmailInput;
}

export interface ProcessRemindersOptions {
  apiKey?: string;
  timeoutMs?: number;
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

  const rsvpIds = uniqueStrings(claimedRows.map((r) => r.rsvp_id));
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
          .select("id, org_id, title, address_text, status, event_private_details(join_url)")
          .in("id", eventIds)
      : Promise.resolve({ data: [] }),
    orgIds.length > 0
      ? admin
          .from("orgs")
          .select("id, name, timezone, status")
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
          .select("id, org_id, first_name, email, reminders_opt_out, unsubscribe_key_version")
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
  ]);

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

  // Keep latest event_manage_tokens row per (org_id, event_id, person_id).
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

  for (const row of claimedRows) {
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
    if (person.reminders_opt_out || suppressedSet.has(normalizedEmail)) {
      await admin
        .from("reminder_sends")
        .update({
          status: "failed",
          attempt_count: MAX_REMINDER_ATTEMPTS,
          last_error: person.reminders_opt_out
            ? "reminders_opt_out"
            : "suppressed",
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
    });

    const contactEmail = orgSettingsMap.get(rsvp.org_id);
    prepared.push({
      reminder: row,
      kind: row.kind,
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
    summary.chunks += 1;

    const idempotencyKey = buildReminderBatchIdempotencyKey(
      chunk.map((item) => item.reminder.id),
    );
    const result = await sendBatchEmails({
      emails: chunk.map((item) => item.email),
      idempotencyKey,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs,
    });

    const nowIso = new Date().toISOString();
    if (result.ok) {
      const logRows = chunk.map((item, idx) => ({
        org_id: item.reminder.org_id,
        rsvp_id: item.reminder.rsvp_id,
        channel: "email" as const,
        kind: item.kind,
        provider_message_id: result.messageIds[idx] ?? null,
      }));

      await Promise.all(
        chunk.map((item, idx) =>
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
      await admin.from("notification_log").insert(logRows);
      summary.sent += chunk.length;
    } else {
      const sanitizedError = scrubPiiString(result.error).slice(0, 500);
      await Promise.all(
        chunk.map(async (item) => {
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
              // Release lease immediately so the next cron cycle can retry failed rows.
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
  }

  return summary;
}
