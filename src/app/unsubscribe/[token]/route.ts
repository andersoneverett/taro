import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { hashRawToken, isKeyVersionAllowed } from "@/lib/tokens";

const TOKEN_HEADERS: HeadersInit = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Content-Type": "text/html; charset=utf-8",
};

function renderPage(content: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <title>Reminder Preferences — AllPolitics</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#F7F5FA;color:#1B1426;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;box-sizing:border-box;">
    <div style="margin-bottom:20px;display:flex;align-items:center;gap:10px;">
      <span style="display:inline-flex;width:32px;height:32px;border-radius:8px;background:#5B3E8C;color:#FFFFFF;font-weight:700;font-size:15px;align-items:center;justify-content:center;">A</span>
      <span style="font-weight:700;font-size:18px;letter-spacing:-0.01em;color:#1B1426;">AllPolitics</span>
    </div>
    <main style="width:100%;max-width:440px;background:#FFFFFF;border:1px solid #D8CCE8;border-radius:16px;overflow:hidden;box-shadow:0 4px 16px rgba(27,20,38,0.06);">
      <div style="height:6px;background:#5B3E8C;"></div>
      <div style="padding:32px;">
        ${content}
      </div>
    </main>
    <p style="margin:20px 0 0;font-size:12px;color:#544A66;text-align:center;">Essential RSVP confirmations &amp; cancellations are unaffected.</p>
  </body>
</html>`;
}

interface RouteContext {
  params: Promise<{ token: string }>;
}

/**
 * GET /unsubscribe/{token}: NEVER mutates state (scanner-safe).
 * Zero third-party scripts, Referrer-Policy: no-referrer, Cache-Control: no-store.
 * Uses <form method="POST"> with no raw token interpolated into HTML.
 */
export async function GET(
  _request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { token } = await context.params;
  if (!token || token.trim().length < 8) {
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Invalid Link</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This unsubscribe link is invalid or malformed.</p>`,
      ),
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const tokenHash = hashRawToken(token.trim());
  const minVersion = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  const admin = createSupabaseAdminClient();
  const { data: person } = await admin
    .from("people")
    .select("id, unsubscribe_key_version, reminders_opt_out")
    .eq("unsubscribe_token_hash", tokenHash)
    .maybeSingle();

  if (!person || !isKeyVersionAllowed(person.unsubscribe_key_version, minVersion)) {
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const statusNote = person.reminders_opt_out
    ? "You are already unsubscribed from automated shift reminders and post-shift follow-up emails."
    : "Click below to stop receiving automated shift reminders and post-shift follow-up emails. You will still receive essential RSVP confirmations and cancellation notices.";

  return new NextResponse(
    renderPage(
      `<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2E6F5E;">AllPolitics</p>
       <h1 style="margin:0 0 12px;font-size:24px;">Unsubscribe from reminders &amp; follow-ups</h1>
       <p style="margin:0 0 24px;line-height:1.5;color:#544A66;">${statusNote}</p>
       <form method="POST">
         <button
           type="submit"
           style="width:100%;background:#5B3E8C;color:#FFFFFF;border:none;border-radius:8px;padding:14px 20px;font-size:16px;font-weight:600;cursor:pointer;"
         >
           Unsubscribe from Reminders &amp; Follow-Ups
         </button>
       </form>`,
    ),
    { status: 200, headers: TOKEN_HEADERS },
  );
}

/**
 * POST /unsubscribe/{token}: Supports RFC 8058 one-click (List-Unsubscribe=One-Click)
 * as well as browser form submissions. Intentionally accepts missing or cross-origin
 * Origin headers because mail clients send one-click POSTs from their own servers;
 * the 256-bit versioned HMAC token is the capability proof.
 */
export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const wantsJson =
    request.headers.get("accept")?.includes("application/json") ?? false;
  const { token } = await context.params;

  if (!token || token.trim().length < 8) {
    if (wantsJson) {
      return NextResponse.json(
        { error: "Invalid unsubscribe link" },
        { status: 400, headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } },
      );
    }
    return new NextResponse(
      renderPage(`<h1 style="margin:0 0 12px;font-size:22px;">Invalid Link</h1>`),
      { status: 400, headers: TOKEN_HEADERS },
    );
  }

  const tokenHash = hashRawToken(token.trim());
  const minVersion = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  const admin = createSupabaseAdminClient();

  const { data: person } = await admin
    .from("people")
    .select("id, unsubscribe_key_version")
    .eq("unsubscribe_token_hash", tokenHash)
    .maybeSingle();

  if (!person || !isKeyVersionAllowed(person.unsubscribe_key_version, minVersion)) {
    if (wantsJson) {
      return NextResponse.json(
        { error: "Unsubscribe link unavailable" },
        { status: 404, headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } },
      );
    }
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const { error: updateError } = await admin
    .from("people")
    .update({ reminders_opt_out: true })
    .eq("id", person.id);

  if (updateError) {
    if (wantsJson) {
      return NextResponse.json(
        { error: "Failed to update preference" },
        { status: 500, headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } },
      );
    }
    return new NextResponse(
      renderPage(`<h1 style="margin:0 0 12px;font-size:22px;">Unable to update preference</h1>`),
      { status: 500, headers: TOKEN_HEADERS },
    );
  }

  if (wantsJson) {
    return NextResponse.json(
      { ok: true, reminders_opt_out: true },
      { status: 200, headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } },
    );
  }

  return new NextResponse(
    renderPage(
      `<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2E6F5E;">Preferences Updated</p>
       <h1 style="margin:0 0 12px;font-size:24px;">You&apos;re unsubscribed</h1>
       <p style="margin:0;line-height:1.5;color:#544A66;">
         You will no longer receive automated shift reminders or post-shift follow-up emails. You will still receive essential RSVP confirmations and cancellation notices for events you RSVP to.
       </p>`,
    ),
    { status: 200, headers: TOKEN_HEADERS },
  );
}
