import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { postLoginDestination, resolveAuthState } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseRouteClient,
} from "@/lib/supabase/server";
import { sanitizeNextPath } from "@/lib/validation/org";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "invite",
  "magiclink",
  "email",
  "signup",
  "recovery",
  "email_change",
]);

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function securityHeaders(extra?: Record<string, string>): HeadersInit {
  return {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...extra,
  };
}

function renderHtmlPage(bodyContent: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <title>Confirm Sign In — Taro</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#F7F5FA;color:#1B1426;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;box-sizing:border-box;">
    <div style="margin-bottom:20px;">
      <img src="/brand/taro-logo-horizontal.svg" alt="Taro" height="32" style="display:block;height:32px;width:auto;" />
    </div>
    <main style="width:100%;max-width:440px;background:#FFFFFF;border:1px solid #D8CCE8;border-radius:16px;overflow:hidden;box-shadow:0 4px 16px rgba(27,20,38,0.06);">
      <div style="height:6px;background:#5B3E8C;"></div>
      <div style="padding:32px;">
        ${bodyContent}
      </div>
    </main>
    <p style="margin:20px 0 0;font-size:12px;color:#544A66;text-align:center;">Protected against automated email link scanners · Powered by Taro</p>
  </body>
</html>`;
}

function isAllowedOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") {
    // Non-browser form POSTs, privacy-preserving no-referrer pages, and
    // sandboxed email previews (e.g. Mailpit) may omit Origin or send "null".
    return true;
  }
  const allowedOrigins = new Set<string>([request.nextUrl.origin]);
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, "");
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  if (host) {
    allowedOrigins.add(`${proto}://${host}`);
  }
  try {
    allowedOrigins.add(new URL(getServerEnv().APP_BASE_URL).origin);
  } catch {
    // Ignore invalid APP_BASE_URL if env not loaded in unit tests.
  }
  return allowedOrigins.has(origin);
}

function resolveNextFromRequest(request: NextRequest): string {
  const directNext = request.nextUrl.searchParams.get("next");
  if (directNext && directNext.trim() !== "") {
    return sanitizeNextPath(directNext, "");
  }

  const redirectTo = request.nextUrl.searchParams.get("redirect_to");
  if (!redirectTo || redirectTo.trim() === "") {
    return "";
  }

  const allowedOrigins = new Set<string>([request.nextUrl.origin]);
  try {
    allowedOrigins.add(new URL(getServerEnv().APP_BASE_URL).origin);
  } catch {
    // Ignore invalid APP_BASE_URL if env not loaded in unit tests.
  }

  try {
    const parsed = new URL(redirectTo, request.nextUrl.origin);
    if (!allowedOrigins.has(parsed.origin)) {
      return "";
    }
    if (parsed.pathname === "/auth/confirm") {
      return sanitizeNextPath(parsed.searchParams.get("next"), "");
    }
    if (parsed.pathname !== "/") {
      return sanitizeNextPath(`${parsed.pathname}${parsed.search}`, "");
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * Scanner-safe GET handler: NEVER consumes token_hash.
 * Renders a confirmation page with a POST form button immune to SafeLinks/Mimecast prefetching.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const tokenHash = request.nextUrl.searchParams.get("token_hash")?.trim() ?? "";
  const typeRaw = request.nextUrl.searchParams.get("type")?.trim() ?? "";
  const safeNext = resolveNextFromRequest(request);

  if (!tokenHash || !ALLOWED_OTP_TYPES.has(typeRaw as EmailOtpType)) {
    const html = renderHtmlPage(`
      <h1 style="margin:0 0 12px;font-size:22px;color:#1B1426;">Invalid Sign-In Link</h1>
      <p style="margin:0 0 20px;line-height:1.5;color:#544A66;">
        This sign-in or invitation link is missing required parameters or is malformed.
      </p>
      <a href="/login" style="display:inline-block;background:#5B3E8C;color:#FFFFFF;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">
        Return to Sign In
      </a>
    `);
    return new NextResponse(html, {
      status: 400,
      headers: securityHeaders({ "Content-Type": "text/html; charset=utf-8" }),
    });
  }

  const heading =
    typeRaw === "invite" ? "Accept Your Invitation" : "Confirm Sign In";
  const description =
    typeRaw === "invite"
      ? "Click the button below to accept your Taro invitation and continue to your account."
      : "Click the button below to finish signing in to Taro.";

  const nextInput = safeNext
    ? `<input type="hidden" name="next" value="${escapeHtml(safeNext)}" />`
    : "";

  const html = renderHtmlPage(`
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2E6F5E;">Taro</p>
    <h1 style="margin:0 0 12px;font-size:24px;color:#1B1426;">${escapeHtml(heading)}</h1>
    <p style="margin:0 0 24px;line-height:1.5;color:#544A66;">${escapeHtml(description)}</p>
    <form method="POST" action="/auth/confirm">
      <input type="hidden" name="token_hash" value="${escapeHtml(tokenHash)}" />
      <input type="hidden" name="type" value="${escapeHtml(typeRaw)}" />
      ${nextInput}
      <button
        type="submit"
        style="width:100%;background:#5B3E8C;color:#FFFFFF;border:none;border-radius:8px;padding:14px 20px;font-size:16px;font-weight:600;cursor:pointer;"
      >
        Continue to Sign In
      </button>
    </form>
  `);

  return new NextResponse(html, {
    status: 200,
    headers: securityHeaders({ "Content-Type": "text/html; charset=utf-8" }),
  });
}

/**
 * POST handler: consumes token_hash server-side via verifyOtp and issues session cookies.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const wantsJson =
    request.headers.get("accept")?.includes("application/json") ?? false;

  if (!isAllowedOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403, headers: securityHeaders() },
    );
  }

  let tokenHash = "";
  let typeRaw = "";
  let nextRaw: string | null = null;

  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        token_hash?: unknown;
        type?: unknown;
        next?: unknown;
      };
      tokenHash = typeof body.token_hash === "string" ? body.token_hash.trim() : "";
      typeRaw = typeof body.type === "string" ? body.type.trim() : "";
      nextRaw = typeof body.next === "string" ? body.next : null;
    } else {
      const formData = await request.formData();
      const rawHash = formData.get("token_hash");
      const rawType = formData.get("type");
      const rawNext = formData.get("next");
      tokenHash = typeof rawHash === "string" ? rawHash.trim() : "";
      typeRaw = typeof rawType === "string" ? rawType.trim() : "";
      nextRaw = typeof rawNext === "string" ? rawNext : null;
    }
  } catch {
    return NextResponse.json(
      { error: "Malformed request body" },
      { status: 400, headers: securityHeaders() },
    );
  }

  if (!tokenHash || !ALLOWED_OTP_TYPES.has(typeRaw as EmailOtpType)) {
    if (wantsJson) {
      return NextResponse.json(
        { error: "Invalid or missing token_hash/type" },
        { status: 400, headers: securityHeaders() },
      );
    }
    return NextResponse.redirect(
      new URL("/login?error=invalid_or_expired_link", request.url),
      { status: 303, headers: securityHeaders() },
    );
  }

  const { supabase, applyCookies } = createSupabaseRouteClient(request);

  const { error: verifyError } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: typeRaw as EmailOtpType,
  });

  if (verifyError) {
    if (wantsJson) {
      return applyCookies(
        NextResponse.json(
          { error: "Invalid or expired sign-in link" },
          { status: 400, headers: securityHeaders() },
        ),
      );
    }
    return applyCookies(
      NextResponse.redirect(
        new URL("/login?error=invalid_or_expired_link", request.url),
        { status: 303, headers: securityHeaders() },
      ),
    );
  }

  // Strictly post-verification linking: link matching active-org people rows
  // only after verifyOtp succeeds (never on request).
  const {
    data: { user: verifiedUser },
  } = await supabase.auth.getUser();
  if (verifiedUser?.id && verifiedUser.email) {
    try {
      const admin = createSupabaseAdminClient();
      const { error: linkError } = await admin.rpc(
        "link_verified_person_accounts",
        {
          p_user_id: verifiedUser.id,
          p_verified_email: verifiedUser.email,
        },
      );
      if (linkError) {
        logger.warn("link_verified_person_accounts returned an error", {
          code: linkError.code,
          message: linkError.message,
        });
      }

      // Auto-provision any unexpired pending self-serve signup matching this
      // verified email's salted hash (strictly post-verification).
      if (verifiedUser.email_confirmed_at) {
        const { hashSignupEmail } = await import("@/lib/signup/pending-signup");
        const emailHash = hashSignupEmail(
          verifiedUser.email,
          getServerEnv().RATE_LIMIT_SALT,
        );
        const { data: pendingRow } = await admin
          .from("pending_org_signups")
          .select("id, client_request_id, payload_hash, email_hash")
          .eq("email_hash", emailHash)
          .is("provisioned_org_id", null)
          .gt("expires_at", new Date().toISOString())
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (pendingRow && pendingRow.email_hash === emailHash) {
          const { error: provErr } = await admin.rpc(
            "provision_self_serve_workspace",
            {
              p_user_id: verifiedUser.id,
              p_pending_signup_id: pendingRow.id,
              p_client_request_id: pendingRow.client_request_id,
              p_payload_hash: pendingRow.payload_hash,
            },
          );
          if (provErr) {
            logger.warn("Auto-provisioning pending signup failed after verifyOtp", {
              code: provErr.code,
              message: provErr.message,
            });
          }
        }
      }
    } catch (err) {
      logger.warn("Failed to run link_verified_person_accounts after verifyOtp", {
        err: err instanceof Error ? err.message : "unknown_error",
      });
    }
  }

  const authState = await resolveAuthState(supabase);
  const destination = authState
    ? postLoginDestination(authState, nextRaw)
    : "/login";

  if (wantsJson) {
    return applyCookies(
      NextResponse.json(
        { ok: true, redirectTo: destination },
        { status: 200, headers: securityHeaders() },
      ),
    );
  }

  return applyCookies(
    NextResponse.redirect(new URL(destination, request.url), {
      status: 303,
      headers: securityHeaders(),
    }),
  );
}
