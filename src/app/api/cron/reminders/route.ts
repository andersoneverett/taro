import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  DEFAULT_OUTBOX_BATCH_SIZE,
  drainOutboxBatch,
} from "@/lib/email/outbox";
import {
  DEFAULT_REMINDER_BATCH_SIZE,
  processDueReminders,
} from "@/lib/email/reminders";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

function isValidCronAuthorization(
  headerValue: string | null,
  expectedSecret: string,
): boolean {
  if (!headerValue || !expectedSecret) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match || !match[1]) {
    return false;
  }
  const providedBuf = Buffer.from(match[1], "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const env = getServerEnv();
  if (
    !isValidCronAuthorization(
      request.headers.get("authorization"),
      env.CRON_SECRET,
    )
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  const { data: prunedCount, error: pruneError } = await admin.rpc(
    "prune_expired_rate_limits",
  );
  if (pruneError) {
    logger.error("Failed to prune expired rate_limits", {
      code: pruneError.code,
    });
  }

  const outbox = await drainOutboxBatch(DEFAULT_OUTBOX_BATCH_SIZE);
  const reminders = await processDueReminders(DEFAULT_REMINDER_BATCH_SIZE);

  logger.info("Completed scheduled reminders and outbox cron", {
    pruned_rate_limits: prunedCount ?? 0,
    outbox,
    reminders,
  });

  return NextResponse.json(
    {
      ok: true,
      pruned_rate_limits: prunedCount ?? 0,
      outbox,
      reminders,
    },
    { status: 200 },
  );
}
