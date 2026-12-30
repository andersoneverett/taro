import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  buildIpRateLimitKey,
  enforceRateLimit,
  FIFTEEN_MINUTES_SECONDS,
  getClientIp,
} from "@/lib/rate-limit";
import { resolveExpectedTurnstileHostname } from "@/lib/security/subdomain";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { emailSchema } from "@/lib/validation/org";

const NO_STORE = { "Cache-Control": "no-store" };

const contactSchema = z
  .object({
    email: emailSchema,
    subject: z
      .string({ message: "Subject is required." })
      .trim()
      .min(1, "Subject is required.")
      .max(160, "Subject must be 160 characters or fewer.")
      .refine((v) => !/[\r\n]/.test(v), "Subject cannot contain line breaks."),
    body: z
      .string({ message: "Message is required." })
      .trim()
      .min(5, "Please include a few more details.")
      .max(4000, "Message must be 4,000 characters or fewer."),
    page_path: z.string().max(300).nullable().optional(),
    turnstile_token: z
      .string({ message: "Please complete the verification check." })
      .trim()
      .min(1)
      .max(4096),
    website: z.string().max(500).optional(),
  })
  .strict();

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Please send a valid JSON request body.", code: "validation_error" },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = contactSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: humanizeZodError(parsed.error, "Please check your message and try again."),
        code: "validation_error",
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const d = parsed.data;
  if (d.website && d.website.trim().length > 0) {
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  }

  const env = getServerEnv();
  const clientIp = getClientIp(request);
  const expectedHostname = resolveExpectedTurnstileHostname(request, {
    surface: "primary",
    appBaseUrl: env.APP_BASE_URL,
  });

  const turnstile = await verifyTurnstileToken({
    token: d.turnstile_token,
    remoteIp: clientIp === "127.0.0.1" ? undefined : clientIp,
    expectedAction: "contact",
    expectedHostname,
  });
  if (!turnstile.success) {
    return NextResponse.json(
      { error: "Human verification failed. Please try again.", code: "turnstile_failed" },
      { status: 400, headers: NO_STORE },
    );
  }

  const ipAllowed = await enforceRateLimit({
    key: buildIpRateLimitKey("contact_ip", clientIp),
    limit: 5,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      { error: "Too many messages sent. Please wait a few minutes.", code: "rate_limited" },
      { status: 429, headers: NO_STORE },
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: msgRow, error: insErr } = await admin
    .from("support_messages")
    .insert({
      org_id: null,
      user_id: null,
      sender_email: d.email,
      subject: d.subject,
      body: d.body,
      page_path: d.page_path ?? null,
    })
    .select("id")
    .single();

  if (insErr || !msgRow) {
    logger.error("Failed to save support message", {
      route: "POST /api/contact",
      pg_code: insErr?.code ?? "unknown",
    });
    return NextResponse.json(
      { error: "Could not submit your message right now.", code: "server_error" },
      { status: 500, headers: NO_STORE },
    );
  }

  // Reserve support quota before notifying fixed operator recipient.
  const quotaKey = msgRow.id ?? randomUUID();
  const { data: qRes } = await admin.rpc("reserve_email_quota_for_outbox", {
    p_org_id: undefined as unknown as string,
    p_outbox_id: quotaKey,
    p_email_class: "support",
  });
  const allowed = (qRes as { allowed?: boolean } | null)?.allowed === true;

  if (allowed) {
    try {
      const from = getFromAddress(env.APP_BASE_URL);
      const recipient = process.env.SUPPORT_INBOX_EMAIL?.trim() || from;
      const sendRes = await sendSingleEmail({
        email: {
          from,
          to: recipient,
          reply_to: d.email,
          subject: `[Contact] ${d.subject}`.slice(0, 160),
          text: `From: ${d.email}\nPage: ${d.page_path ?? "n/a"}\n\n${d.body}`,
          html: `<p><strong>From:</strong> ${escapeHtml(d.email)}</p><p><strong>Page:</strong> ${escapeHtml(d.page_path ?? "n/a")}</p><hr /><pre style="white-space:pre-wrap;font-family:sans-serif;">${escapeHtml(d.body)}</pre>`,
        },
        idempotencyKey: `support-contact-${quotaKey}`,
      });
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: quotaKey,
        p_outcome: sendRes.ok ? "sent" : sendRes.indeterminate ? "unknown" : "sent",
      });
    } catch {
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: quotaKey,
        p_outcome: "unknown",
      });
    }
  }

  return NextResponse.json({ ok: true, id: msgRow.id }, { status: 201, headers: NO_STORE });
}
