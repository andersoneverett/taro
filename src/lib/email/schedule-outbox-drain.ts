import { after } from "next/server";
import { drainSingleOutboxRow } from "@/lib/email/outbox";

/**
 * Schedules a best-effort post-response drain of a single email_outbox row via
 * Next.js `after()`. When route handlers are invoked directly outside a Next.js
 * request scope (for example in Vitest integration tests), `after()` throws
 * synchronously; we swallow that cleanly so the row stays queued for cron or
 * explicit test draining instead of failing the response.
 */
export function scheduleOutboxDrain(outboxId: string): void {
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
  }
}
