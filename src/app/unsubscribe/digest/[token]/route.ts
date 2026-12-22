import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { escapeHtml } from "@/lib/email/template-renderer";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyDigestUnsubscribeToken } from "@/lib/tokens";

const TOKEN_HEADERS: HeadersInit = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Content-Type": "text/html; charset=utf-8",
};

const JSON_HEADERS: HeadersInit = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function renderPage(content: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <title>Weekly Digest Preferences — AllPolitics</title>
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
    <p style="margin:20px 0 0;font-size:12px;color:#544A66;text-align:center;">Volunteer shift reminders &amp; RSVP confirmations are unaffected.</p>
  </body>
</html>`;
}

interface RouteContext {
  params: Promise<{ token: string }>;
}

/**
 * GET /unsubscribe/digest/{token}: STRICTLY READ-ONLY (scanner-safe).
 * Never mutates DB state on mail-scanner prefetch.
 * Zero third-party scripts, Referrer-Policy: no-referrer, Cache-Control: no-store,
 * and <form method="POST"> with zero raw token interpolated into HTML.
 */
export async function GET(
  _request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { token } = await context.params;
  const env = getServerEnv();
  const verified = verifyDigestUnsubscribeToken({
    token: token ?? "",
    secrets: env.tokenSecrets,
    minKeyVersion: env.TOKEN_SECRET_MIN_VERSION,
  });

  if (!verified.ok) {
    if (verified.reason === "malformed") {
      return new NextResponse(
        renderPage(
          `<h1 style="margin:0 0 12px;font-size:22px;">Invalid Link</h1>
           <p style="margin:0;line-height:1.5;color:#544A66;">This digest unsubscribe link is invalid or malformed.</p>`,
        ),
        { status: 400, headers: TOKEN_HEADERS },
      );
    }
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This digest unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const admin = createSupabaseAdminClient();
  const [{ data: org }, { data: settings }] = await Promise.all([
    admin
      .from("orgs")
      .select("id, name")
      .eq("id", verified.orgId)
      .maybeSingle(),
    admin
      .from("org_private_settings")
      .select("weekly_digest_enabled, digest_unsubscribe_key_version")
      .eq("org_id", verified.orgId)
      .maybeSingle(),
  ]);

  if (
    !org ||
    !settings ||
    verified.keyVersion < settings.digest_unsubscribe_key_version
  ) {
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This digest unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const safeOrgName = escapeHtml(org.name);
  const statusNote = settings.weekly_digest_enabled
    ? `Click below to stop receiving the Weekly Coordinator Digest for <strong>${safeOrgName}</strong>. Volunteer shift reminders and transactional RSVP emails will continue normally.`
    : `The Weekly Coordinator Digest for <strong>${safeOrgName}</strong> is already turned off.`;

  return new NextResponse(
    renderPage(
      `<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2E6F5E;">Coordinator Digest</p>
       <h1 style="margin:0 0 12px;font-size:24px;">Unsubscribe from Weekly Digest</h1>
       <p style="margin:0 0 24px;line-height:1.5;color:#544A66;">${statusNote}</p>
       <form method="POST">
         <button
           type="submit"
           style="width:100%;background:#5B3E8C;color:#FFFFFF;border:none;border-radius:8px;padding:14px 20px;font-size:16px;font-weight:600;cursor:pointer;"
         >
           Unsubscribe from Weekly Digest
         </button>
       </form>`,
    ),
    { status: 200, headers: TOKEN_HEADERS },
  );
}

/**
 * POST /unsubscribe/digest/{token}: RFC 8058 one-click & browser form submit.
 * Intentionally accepts missing or cross-origin Origin headers because mail
 * clients POST from their own servers; the signed HMAC token is the proof.
 */
export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const wantsJson =
    request.headers.get("accept")?.includes("application/json") ?? false;
  const { token } = await context.params;
  const env = getServerEnv();
  const verified = verifyDigestUnsubscribeToken({
    token: token ?? "",
    secrets: env.tokenSecrets,
    minKeyVersion: env.TOKEN_SECRET_MIN_VERSION,
  });

  if (!verified.ok) {
    if (verified.reason === "malformed") {
      if (wantsJson) {
        return NextResponse.json(
          { error: "Invalid digest unsubscribe link" },
          { status: 400, headers: JSON_HEADERS },
        );
      }
      return new NextResponse(
        renderPage(
          `<h1 style="margin:0 0 12px;font-size:22px;">Invalid Link</h1>`,
        ),
        { status: 400, headers: TOKEN_HEADERS },
      );
    }
    if (wantsJson) {
      return NextResponse.json(
        { error: "Digest unsubscribe link unavailable" },
        { status: 404, headers: JSON_HEADERS },
      );
    }
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This digest unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: settings } = await admin
    .from("org_private_settings")
    .select("digest_unsubscribe_key_version")
    .eq("org_id", verified.orgId)
    .maybeSingle();

  if (
    !settings ||
    verified.keyVersion < settings.digest_unsubscribe_key_version
  ) {
    if (wantsJson) {
      return NextResponse.json(
        { error: "Digest unsubscribe link unavailable" },
        { status: 404, headers: JSON_HEADERS },
      );
    }
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>
         <p style="margin:0;line-height:1.5;color:#544A66;">This digest unsubscribe link is invalid or has been revoked.</p>`,
      ),
      { status: 404, headers: TOKEN_HEADERS },
    );
  }

  const { error: rpcError } = await admin.rpc(
    "disable_org_weekly_digest_by_unsubscribe",
    { p_org_id: verified.orgId },
  );

  if (rpcError) {
    if (rpcError.code === "P0002") {
      if (wantsJson) {
        return NextResponse.json(
          { error: "Organization settings not found" },
          { status: 404, headers: JSON_HEADERS },
        );
      }
      return new NextResponse(
        renderPage(
          `<h1 style="margin:0 0 12px;font-size:22px;">Link Unavailable</h1>`,
        ),
        { status: 404, headers: TOKEN_HEADERS },
      );
    }
    if (wantsJson) {
      return NextResponse.json(
        { error: "Failed to update digest preference" },
        { status: 500, headers: JSON_HEADERS },
      );
    }
    return new NextResponse(
      renderPage(
        `<h1 style="margin:0 0 12px;font-size:22px;">Unable to update preference</h1>`,
      ),
      { status: 500, headers: TOKEN_HEADERS },
    );
  }

  if (wantsJson) {
    return NextResponse.json(
      { ok: true, weekly_digest_enabled: false },
      { status: 200, headers: JSON_HEADERS },
    );
  }

  return new NextResponse(
    renderPage(
      `<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2E6F5E;">Preferences Updated</p>
       <h1 style="margin:0 0 12px;font-size:24px;">Weekly digest disabled</h1>
       <p style="margin:0;line-height:1.5;color:#544A66;">
         This organization will no longer receive the Weekly Coordinator Digest. You can re-enable it anytime under Organization Settings → Emails. Volunteer reminders and RSVP confirmations are unaffected.
       </p>`,
    ),
    { status: 200, headers: TOKEN_HEADERS },
  );
}
