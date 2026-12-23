import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { escapeHtml } from "@/lib/email/template-renderer";
import {
  getFromAddress,
  MissingEmailFromAddressError,
  sendSingleEmail,
} from "@/lib/email/resend";
import { logger } from "@/lib/logger";
import {
  buildIpRateLimitKey,
  enforceRateLimit,
  FIFTEEN_MINUTES_SECONDS,
  getClientIp,
  getTurnstileRemoteIp,
} from "@/lib/rate-limit";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { requestAccessSchema } from "@/lib/validation/request-access";

const REQUEST_ACCESS_IP_LIMIT = 5;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function resolveRequestAccessRecipient(): string | null {
  const candidates = [
    process.env.REQUEST_ACCESS_TO_EMAIL,
    process.env.CONTACT_EMAIL,
    process.env.EMAIL_FROM_ADDRESS,
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const angleMatch = trimmed.match(/<([^<>]+)>$/);
    const email = (angleMatch?.[1] ?? trimmed).trim().toLowerCase();
    if (email.includes("@") && !email.endsWith("@example.com")) {
      return email;
    }
  }
  return null;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Please check your request and try again." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = requestAccessSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Please fill in all required fields.",
      },
      { status: 422, headers: NO_STORE_HEADERS },
    );
  }

  const clientIp = getClientIp(request);
  const turnstile = await verifyTurnstileToken({
    token: parsed.data.turnstile_token,
    remoteIp: getTurnstileRemoteIp(clientIp),
  });
  if (!turnstile.success) {
    return NextResponse.json(
      {
        error: "Human verification failed. Please refresh and try again.",
        code: "turnstile_failed",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const ipAllowed = await enforceRateLimit({
    key: buildIpRateLimitKey("request_access_ip", clientIp),
    limit: REQUEST_ACCESS_IP_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!ipAllowed) {
    return NextResponse.json(
      {
        error:
          "Too many access requests from this connection. Please wait a few minutes and try again.",
        code: "rate_limited",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  let fromAddress: string;
  try {
    fromAddress = getFromAddress();
  } catch (err) {
    if (err instanceof MissingEmailFromAddressError) {
      logger.error("request_access_email_sender_missing", {
        route: "/api/public/request-access",
      });
    }
    return NextResponse.json(
      {
        error:
          "Access requests are temporarily unavailable. Please try again shortly.",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const recipient = resolveRequestAccessRecipient();
  if (!recipient) {
    logger.error("request_access_recipient_missing", {
      route: "/api/public/request-access",
    });
    return NextResponse.json(
      {
        error:
          "Access requests are temporarily unavailable. Please try again shortly.",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { name, email, organization, race_or_office, message } = parsed.data;
  const subject = `Taro pilot access request — ${organization}`;
  const textLines = [
    "New Taro pilot access request",
    "",
    `Name: ${name}`,
    `Email: ${email}`,
    `Organization / Campaign: ${organization}`,
    `Race or office: ${race_or_office || "Not provided"}`,
    "",
    "Message:",
    message || "No additional notes provided.",
  ];

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin: 0; padding: 24px 16px; background-color: #F7F5FA; color: #1B1426; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border: 1px solid #C2B2D8; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background-color: #5B3E8C;"></div>
      <div style="padding: 28px;">
        <p style="font-size: 12px; font-weight: 700; color: #2E6F5E; text-transform: uppercase; letter-spacing: 0.08em; margin: 0 0 8px;">Pilot Access Request</p>
        <h1 style="font-size: 20px; color: #1B1426; margin: 0 0 16px;">${escapeHtml(organization)}</h1>
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr><td style="padding: 6px 0; color: #544A66; width: 140px;"><strong>Name</strong></td><td style="padding: 6px 0;">${escapeHtml(name)}</td></tr>
          <tr><td style="padding: 6px 0; color: #544A66;"><strong>Email</strong></td><td style="padding: 6px 0;">${escapeHtml(email)}</td></tr>
          <tr><td style="padding: 6px 0; color: #544A66;"><strong>Organization</strong></td><td style="padding: 6px 0;">${escapeHtml(organization)}</td></tr>
          <tr><td style="padding: 6px 0; color: #544A66;"><strong>Race / Office</strong></td><td style="padding: 6px 0;">${escapeHtml(race_or_office || "Not provided")}</td></tr>
        </table>
        <div style="margin-top: 16px; padding: 14px 16px; background-color: #EFEAF6; border: 1px solid #C2B2D8; border-radius: 10px;">
          <p style="margin: 0 0 6px; font-size: 12px; font-weight: 700; color: #472F70; text-transform: uppercase;">Notes</p>
          <p style="margin: 0; white-space: pre-wrap;">${escapeHtml(message || "No additional notes provided.")}</p>
        </div>
      </div>
    </div>
  </body>
</html>`;

  const result = await sendSingleEmail({
    email: {
      from: fromAddress,
      to: recipient,
      reply_to: email,
      subject,
      html,
      text: textLines.join("\n"),
    },
    idempotencyKey: `request-access-${randomUUID()}`,
  });

  if (!result.ok) {
    logger.error("request_access_email_failed", {
      route: "/api/public/request-access",
      statusCode: result.statusCode,
      error: result.error,
    });
    return NextResponse.json(
      {
        error:
          "We couldn't send your request right now. Please try again in a moment.",
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      message:
        "Thanks for reaching out. We received your request and will follow up by email.",
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
