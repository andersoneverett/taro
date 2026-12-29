import { after } from "next/server";
import { drainSingleOutboxRow } from "@/lib/email/outbox";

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
