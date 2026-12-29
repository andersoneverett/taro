import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  extractBroadcastAttributionFromWebhookEvent,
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
  const broadcastAttribution = extractBroadcastAttributionFromWebhookEvent(payload);
  const admin = createSupabaseAdminClient();

  if (suppressions.length > 0) {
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

    const hardBounceEmails = suppressions
      .filter((s) => s.reason === "hard_bounce")
      .map((s) => s.email);
    if (hardBounceEmails.length > 0) {
      const { error: badEmailErr } = await admin
        .from("people")
        .update({ bad_email: true })
        .in("email", hardBounceEmails);
      if (badEmailErr) {
        logger.error("Failed to mark bad_email on hard bounce", {
          count: hardBounceEmails.length,
          code: badEmailErr.code,
        });
      }
    }

    const complaintEmails = suppressions
      .filter((s) => s.reason === "complaint")
      .map((s) => s.email);
    if (complaintEmails.length > 0) {
      const { error: optOutErr } = await admin
        .from("people")
        .update({
          broadcast_opt_out: true,
          broadcast_opt_out_at: nowIso,
        })
        .in("email", complaintEmails)
        .eq("broadcast_opt_out", false);
      if (optOutErr) {
        logger.error("Failed to mark broadcast_opt_out on complaint", {
          count: complaintEmails.length,
          code: optOutErr.code,
        });
      }
    }

    logger.info("Processed Resend suppression webhook", {
      suppressed_count: suppressions.length,
    });
  }

  let broadcastAttributed = false;
  if (broadcastAttribution) {
    const { data: attrRes, error: attrErr } = await admin.rpc(
      "record_broadcast_webhook_event",
      {
        p_event_type: broadcastAttribution.eventType,
        ...(broadcastAttribution.providerMessageId
          ? { p_provider_message_id: broadcastAttribution.providerMessageId }
          : {}),
        ...(broadcastAttribution.broadcastSendId
          ? { p_broadcast_send_id: broadcastAttribution.broadcastSendId }
          : {}),
      },
    );

    if (attrErr) {
      logger.error("Failed to record broadcast webhook attribution", {
        event_type: broadcastAttribution.eventType,
        code: attrErr.code,
      });
      return NextResponse.json(
        { error: "Failed to record webhook attribution" },
        { status: 500 },
      );
    }

    if (
      attrRes &&
      typeof attrRes === "object" &&
      !Array.isArray(attrRes) &&
      (attrRes as { incremented?: unknown }).incremented === true
    ) {
      broadcastAttributed = true;
    }
  }

  return NextResponse.json(
    {
      ok: true,
      suppressed_count: suppressions.length,
      ...(broadcastAttribution ? { broadcast_attributed: broadcastAttributed } : {}),
    },
    { status: 200 },
  );
}
