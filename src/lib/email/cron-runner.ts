import { logger, scrubPiiString } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  DEFAULT_FOLLOWUP_BATCH_SIZE,
  processDueFollowups,
  type ProcessFollowupsSummary,
} from "@/lib/email/followups";
import {
  DEFAULT_OUTBOX_BATCH_SIZE,
  drainOutboxBatch,
  type OutboxDrainSummary,
} from "@/lib/email/outbox";
import {
  DEFAULT_REMINDER_BATCH_SIZE,
  processDueReminders,
  type ProcessRemindersSummary,
} from "@/lib/email/reminders";
import {
  processBroadcastSends,
  type ProcessBroadcastsSummary,
} from "@/lib/email/broadcast";
import {
  DEFAULT_DIGEST_BATCH_SIZE,
  processDueWeeklyDigests,
  type ProcessWeeklyDigestsSummary,
} from "@/lib/email/weekly-digest";

export type PhaseStatus = "ok" | "partial" | "failed";

export interface CronPhaseResult<T> {
  status: PhaseStatus;
  error?: string;
  [key: string]: unknown;
  _summary?: T;
}

export interface CronJobResult {
  ok: true;
  pruned_rate_limits: number;
  pruned_email_payloads: number;
  outbox: OutboxDrainSummary & { status: PhaseStatus; error?: string };
  reminders: ProcessRemindersSummary & { status: PhaseStatus; error?: string };
  followups: ProcessFollowupsSummary & { status: PhaseStatus; error?: string };
  weekly_digests: ProcessWeeklyDigestsSummary & {
    status: PhaseStatus;
    error?: string;
  };
  broadcasts: ProcessBroadcastsSummary & {
    status: PhaseStatus;
    error?: string;
  };
}

export interface CronJobDependencies {
  pruneRateLimits?: () => Promise<number>;
  pruneEmailPayloads?: () => Promise<number>;
  drainOutbox?: () => Promise<OutboxDrainSummary>;
  processReminders?: () => Promise<ProcessRemindersSummary>;
  processFollowups?: () => Promise<ProcessFollowupsSummary>;
  processWeeklyDigests?: () => Promise<ProcessWeeklyDigestsSummary>;
  processBroadcasts?: () => Promise<ProcessBroadcastsSummary>;
}

function classifyPhaseStatus(params: {
  claimed: number;
  sent: number;
  failed: number;
  unknown: number;
  budgetExceeded?: boolean;
}): PhaseStatus {
  const errorCount = params.failed + params.unknown;
  if (params.budgetExceeded) {
    return "partial";
  }
  if (errorCount === 0) {
    return "ok";
  }
  if (params.sent > 0) {
    return "partial";
  }
  return params.claimed > 0 && errorCount >= params.claimed
    ? "failed"
    : "partial";
}

export async function runScheduledCronJob(
  deps: CronJobDependencies = {},
): Promise<CronJobResult> {
  const admin = createSupabaseAdminClient();

  const pruneRateLimits =
    deps.pruneRateLimits ??
    (async () => {
      const { data, error } = await admin.rpc("prune_expired_rate_limits");
      if (error) {
        throw new Error(error.code ?? "prune_expired_rate_limits_failed");
      }
      return data ?? 0;
    });

  const pruneEmailPayloads =
    deps.pruneEmailPayloads ??
    (async () => {
      const { data, error } = await admin.rpc("prune_expired_email_payloads");
      if (error) {
        throw new Error(error.code ?? "prune_expired_email_payloads_failed");
      }
      return data ?? 0;
    });

  const drainOutbox =
    deps.drainOutbox ?? (() => drainOutboxBatch(DEFAULT_OUTBOX_BATCH_SIZE));
  const processReminders =
    deps.processReminders ??
    (() => processDueReminders(DEFAULT_REMINDER_BATCH_SIZE));
  const processFollowups =
    deps.processFollowups ??
    (() => processDueFollowups(DEFAULT_FOLLOWUP_BATCH_SIZE));
  const processWeeklyDigests =
    deps.processWeeklyDigests ??
    (() => processDueWeeklyDigests(DEFAULT_DIGEST_BATCH_SIZE));
  const processBroadcasts =
    deps.processBroadcasts ?? (() => processBroadcastSends());

  // Phase 1: Prune expired rate limits and >25h sent email payloads.
  let prunedRateLimits = 0;
  try {
    prunedRateLimits = await pruneRateLimits();
  } catch (err) {
    logger.error("Cron phase failed: prune_expired_rate_limits", {
      err: err instanceof Error ? scrubPiiString(err.message) : "unknown",
    });
  }

  let prunedEmailPayloads = 0;
  try {
    prunedEmailPayloads = await pruneEmailPayloads();
  } catch (err) {
    logger.error("Cron phase failed: prune_expired_email_payloads", {
      err: err instanceof Error ? scrubPiiString(err.message) : "unknown",
    });
  }

  // Phase 2: Outbox drain.
  let outbox: CronJobResult["outbox"];
  try {
    const res = await drainOutbox();
    outbox = {
      ...res,
      status: classifyPhaseStatus(res),
    };
  } catch (err) {
    const msg = err instanceof Error ? scrubPiiString(err.message) : "unknown";
    logger.error("Cron phase failed: outbox", { err: msg });
    outbox = {
      claimed: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      suppressed: 0,
      status: "failed",
      error: msg,
    };
  }

  // Phase 3: Reminders.
  let reminders: CronJobResult["reminders"];
  try {
    const res = await processReminders();
    reminders = {
      ...res,
      status: classifyPhaseStatus(res),
    };
  } catch (err) {
    const msg = err instanceof Error ? scrubPiiString(err.message) : "unknown";
    logger.error("Cron phase failed: reminders", { err: msg });
    reminders = {
      claimed: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      suppressed: 0,
      chunks: 0,
      status: "failed",
      error: msg,
    };
  }

  // Phase 4: Post-shift follow-ups.
  let followups: CronJobResult["followups"];
  try {
    const res = await processFollowups();
    followups = {
      ...res,
      status: classifyPhaseStatus(res),
    };
  } catch (err) {
    const msg = err instanceof Error ? scrubPiiString(err.message) : "unknown";
    logger.error("Cron phase failed: followups", { err: msg });
    followups = {
      claimed: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      suppressed: 0,
      deleted: 0,
      deferred: 0,
      budgetExceeded: false,
      status: "failed",
      error: msg,
    };
  }

  // Phase 5: Weekly coordinator digest.
  let weeklyDigests: CronJobResult["weekly_digests"];
  try {
    const res = await processWeeklyDigests();
    weeklyDigests = {
      ...res,
      status: classifyPhaseStatus(res),
    };
  } catch (err) {
    const msg = err instanceof Error ? scrubPiiString(err.message) : "unknown";
    logger.error("Cron phase failed: weekly_digests", { err: msg });
    weeklyDigests = {
      claimed: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      suppressed: 0,
      deleted: 0,
      deferred: 0,
      budgetExceeded: false,
      status: "failed",
      error: msg,
    };
  }

  // Phase 6: Broadcast emails drain.
  let broadcasts: CronJobResult["broadcasts"];
  try {
    const res = await processBroadcasts();
    broadcasts = {
      ...res,
      status: classifyPhaseStatus(res),
    };
  } catch (err) {
    const msg = err instanceof Error ? scrubPiiString(err.message) : "unknown";
    logger.error("Cron phase failed: broadcasts", { err: msg });
    broadcasts = {
      claimed: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      suppressed: 0,
      cancelled: 0,
      deferred: 0,
      budgetExceeded: false,
      status: "failed",
      error: msg,
    };
  }

  const result: CronJobResult = {
    ok: true,
    pruned_rate_limits: prunedRateLimits,
    pruned_email_payloads: prunedEmailPayloads,
    outbox,
    reminders,
    followups,
    weekly_digests: weeklyDigests,
    broadcasts,
  };

  logger.info("Completed scheduled reminders, follow-ups, digest, broadcasts & outbox cron", {
    pruned_rate_limits: result.pruned_rate_limits,
    pruned_email_payloads: result.pruned_email_payloads,
    outbox: result.outbox,
    reminders: result.reminders,
    followups: result.followups,
    weekly_digests: result.weekly_digests,
    broadcasts: result.broadcasts,
  });

  return result;
}
