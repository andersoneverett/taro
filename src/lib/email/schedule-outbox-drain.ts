import { after } from "next/server";
import { drainOutboxBatch, drainSingleOutboxRow } from "@/lib/email/outbox";

/**
 * Schedules a best-effort post-response drain of a single email_outbox row via
 * Next.js `after()`. In production Next.js requests, `after()` registers the
 * callback synchronously without delaying the HTTP response. When route
 * handlers are invoked directly outside a Next.js request scope (for example
 * in Vitest integration tests), `after()` throws synchronously and we fall
 * back to draining inline so direct route tests observe the same delivery.
 */
export async function scheduleOutboxDrain(outboxId: string): Promise<void> {
  try {
    after(async () => {
      try {
        await drainSingleOutboxRow(outboxId);
      } catch {
        // Best-effort post-response drain; cron retries any undelivered row.
      }
    });
  } catch {
    // Outside a Next.js request scope (e.g. direct route handler tests).
    try {
      await drainSingleOutboxRow(outboxId);
    } catch {
      // Best-effort fallback drain; cron retries any undelivered row.
    }
  }
}

/**
 * Schedules a best-effort post-response batch drain of pending email_outbox rows.
 */
export async function scheduleOutboxBatchDrain(limit: number): Promise<void> {
  const capped = Math.max(1, Math.min(25, Math.floor(limit)));
  try {
    after(async () => {
      try {
        await drainOutboxBatch(capped);
      } catch {
        // Best-effort post-response drain; cron retries remaining rows.
      }
    });
  } catch {
    try {
      await drainOutboxBatch(capped);
    } catch {
      // Best-effort fallback drain; cron retries remaining rows.
    }
  }
}
