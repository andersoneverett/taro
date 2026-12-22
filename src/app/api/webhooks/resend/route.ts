import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  extractSuppressionsFromWebhookEvent,
  verifyResendWebhookSignature,
} from "@/lib/email/webhook";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const rawBody = await request.text();
  const env = getServerEnv();

  const verification = verifyResendWebhookSignature({
    rawBody,
    headers: {
      svixId: request.headers.get("svix-id"),
      svixTimestamp: request.headers.get("svix-timestamp"),
      svixSignature: request.headers.get("svix-signature"),
    },
    secret: env.RESEND_WEBHOOK_SECRET,
  });

  if (!verification.valid) {
    logger.warn("Rejected Resend webhook signature", {
      reason: verification.reason,
    });
    return NextResponse.json(
      { error: "Invalid webhook signature" },
      { status: 401 },
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const suppressions = extractSuppressionsFromWebhookEvent(payload);
  if (suppressions.length > 0) {
    const admin = createSupabaseAdminClient();
    const nowIso = new Date().toISOString();
    const { error } = await admin.from("email_suppressions").upsert(
      suppressions.map((entry) => ({
        email: entry.email,
        reason: entry.reason,
        suppressed_at: nowIso,
      })),
      { onConflict: "email" },
    );

    if (error) {
      logger.error("Failed to persist email suppressions from webhook", {
        count: suppressions.length,
        code: error.code,
      });
      return NextResponse.json(
        { error: "Failed to persist suppression" },
        { status: 500 },
      );
    }

    logger.info("Processed Resend suppression webhook", {
      suppressed_count: suppressions.length,
    });
  }

  return NextResponse.json(
    { ok: true, suppressed_count: suppressions.length },
    { status: 200 },
  );
}
