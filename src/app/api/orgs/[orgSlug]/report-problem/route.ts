import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { getFromAddress, sendSingleEmail } from "@/lib/email/resend";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { enforceRateLimit, FIFTEEN_MINUTES_SECONDS } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

const reportProblemSchema = z
  .object({
    subject: z
      .string({ message: "Summary is required." })
      .trim()
      .min(1, "Summary is required.")
      .max(160, "Summary must be 160 characters or fewer.")
      .refine((v) => !/[\r\n]/.test(v), "Summary cannot contain line breaks."),
    body: z
      .string({ message: "Description is required." })
      .trim()
      .min(5, "Please describe what happened.")
      .max(4000, "Description must be 4,000 characters or fewer."),
    page_path: z.string().max(300).nullable().optional(),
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

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = reportProblemSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Please check your report details."),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const allowedRate = await enforceRateLimit({
    key: `report_problem:${guard.auth.userId}`,
    limit: 10,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!allowedRate) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Too many reports submitted. Please wait a few minutes.", code: "rate_limited" },
        { status: 429, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  // Server-derived user_id, org_id, and sender_email (never trusted from request body).
  const { data: msgRow, error: insErr } = await admin
    .from("support_messages")
    .insert({
      org_id: guard.org.id,
      user_id: guard.auth.userId,
      sender_email: guard.auth.email,
      subject: d.subject,
      body: d.body,
      page_path: d.page_path ?? null,
    })
    .select("id")
    .single();

  if (insErr || !msgRow) {
    logger.error("Failed to save problem report", {
      route: "POST /api/orgs/[orgSlug]/report-problem",
      pg_code: insErr?.code ?? "unknown",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not submit your report right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const { data: qRes } = await admin.rpc("reserve_email_quota_for_outbox", {
    p_org_id: guard.org.id,
    p_outbox_id: msgRow.id,
    p_email_class: "support",
  });
  if ((qRes as { allowed?: boolean } | null)?.allowed === true) {
    try {
      const from = getFromAddress(env.APP_BASE_URL);
      const recipient = process.env.SUPPORT_INBOX_EMAIL?.trim() || from;
      const sendRes = await sendSingleEmail({
        email: {
          from,
          to: recipient,
          reply_to: guard.auth.email,
          subject: `[Report: ${guard.org.slug}] ${d.subject}`.slice(0, 160),
          text: `Org: ${guard.org.name} (${guard.org.slug})\nUser: ${guard.auth.email}\nPage: ${d.page_path ?? "n/a"}\n\n${d.body}`,
          html: `<p><strong>Workspace:</strong> ${escapeHtml(guard.org.name)} (${escapeHtml(guard.org.slug)})</p><p><strong>From:</strong> ${escapeHtml(guard.auth.email)}</p><p><strong>Page:</strong> ${escapeHtml(d.page_path ?? "n/a")}</p><hr /><pre style="white-space:pre-wrap;font-family:sans-serif;">${escapeHtml(d.body)}</pre>`,
        },
        idempotencyKey: `support-report-${msgRow.id}`,
      });
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: msgRow.id,
        p_outcome: sendRes.ok ? "sent" : "unknown",
      });
    } catch {
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: msgRow.id,
        p_outcome: "unknown",
      });
    }
  }

  return guard.applyCookies(
    NextResponse.json({ ok: true, id: msgRow.id }, { status: 201, headers: NO_STORE }),
  );
}
