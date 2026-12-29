import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { canAccessOrgFinancials, requireOrgRole } from "@/lib/auth/guards";
import {
  BROADCAST_TEST_SEND_HOURLY_LIMIT,
  isBroadcastFinancialLive,
  renderBroadcastEmail,
} from "@/lib/email/broadcast";
import {
  getFromAddress,
  MissingEmailFromAddressError,
  sendSingleEmail,
} from "@/lib/email/resend";
import { getServerEnv } from "@/lib/env";
import {
  buildSaltedRateLimitKey,
  enforceRateLimit,
} from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; broadcastId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const ONE_HOUR_SECONDS = 3600;
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid broadcast ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: broadcast, error } = await admin
    .from("broadcast_emails")
    .select(
      "id, org_id, subject, preview_text, body_markdown, cta_label, cta_url, audience_type, segment_id, requires_financial_access",
    )
    .eq("id", broadcastId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not load this broadcast. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  if (!broadcast) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Broadcast not found in this workspace.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  const isFinancial = await isBroadcastFinancialLive(admin, broadcast);
  if (isFinancial && !canAccessOrgFinancials(guard.auth, guard.org.id)) {
    const membership = guard.auth.memberships.find(
      (m) => m.org.id === guard.org.id,
    );
    const needsMfa = Boolean(
      membership?.role === "organizer" &&
        membership.canCallTime &&
        guard.auth.aal !== "aal2",
    );
    return guard.applyCookies(
      NextResponse.json(
        {
          error: needsMfa
            ? "Multi-factor authentication (TOTP) is required to test-send donor broadcasts."
            : "Call Time / donor access is required to test-send this broadcast.",
          code: needsMfa ? "mfa_required" : "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  // Strictly send test email to the authenticated actor's own verified auth.users.email
  const actorEmail = guard.auth.email.trim().toLowerCase();
  if (!actorEmail || !actorEmail.includes("@")) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Your account does not have a valid verified email address.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const rateKey = buildSaltedRateLimitKey(
    "broadcast_test_send",
    `${guard.org.id}:${broadcastId}`,
    env.RATE_LIMIT_SALT,
  );
  const allowed = await enforceRateLimit({
    key: rateKey,
    limit: BROADCAST_TEST_SEND_HOURLY_LIMIT,
    windowSeconds: ONE_HOUR_SECONDS,
  });

  if (!allowed) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Test-send limit reached (5 per broadcast per hour). Please wait before sending another preview.",
          code: "rate_limited",
        },
        { status: 429, headers: NO_STORE },
      ),
    );
  }

  const { data: suppressedRow } = await admin
    .from("email_suppressions")
    .select("email")
    .eq("email", actorEmail)
    .maybeSingle();

  if (suppressedRow) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Your email address is currently suppressed due to a prior bounce or complaint.",
          code: "email_suppressed",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  let fromAddress: string;
  try {
    fromAddress = getFromAddress();
  } catch (err) {
    const message =
      err instanceof MissingEmailFromAddressError
        ? "Email sending is not configured yet. Ask your platform operator to configure a verified sender address."
        : "Email sender configuration error.";
    return guard.applyCookies(
      NextResponse.json(
        { error: message, code: "email_not_configured" },
        { status: 503, headers: NO_STORE },
      ),
    );
  }

  const { data: orgSettings } = await admin
    .from("org_private_settings")
    .select("contact_email, mailing_address, paid_for_by")
    .eq("org_id", guard.org.id)
    .maybeSingle();

  const email = renderBroadcastEmail({
    from: fromAddress,
    to: actorEmail,
    replyTo: orgSettings?.contact_email ?? null,
    orgName: guard.org.name,
    brandColor: guard.org.brand_color,
    subject: broadcast.subject,
    previewText: broadcast.preview_text,
    bodyMarkdown: broadcast.body_markdown,
    ctaLabel: broadcast.cta_label,
    ctaUrl: broadcast.cta_url,
    paidForBy: orgSettings?.paid_for_by ?? null,
    mailingAddress: orgSettings?.mailing_address ?? null,
    isTest: true,
  });

  const sendResult = await sendSingleEmail({
    email,
    idempotencyKey: `broadcast-test-${broadcastId}-${guard.auth.userId}-${Date.now()}`,
  });

  if (!sendResult.ok) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Could not deliver the test email right now. Please try again in a moment.",
          code: "send_failed",
        },
        { status: 502, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { ok: true, sent_to: actorEmail, subject: email.subject },
      { status: 200, headers: NO_STORE },
    ),
  );
}
