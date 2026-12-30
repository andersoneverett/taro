import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  FIFTEEN_MINUTES_SECONDS,
  HOST_IP_LIMIT,
  HOST_TOKEN_LIMIT,
  buildHostTokenRateLimitKey,
  buildIpRateLimitKey,
  enforceRateLimit,
  getClientIp,
} from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { hashRawToken, isKeyVersionAllowed } from "@/lib/tokens";

export const HOST_HEADERS: HeadersInit = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

const HOST_TOKEN_FORMAT_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export type HostTokenGuardResult =
  | { ok: true; tokenHash: string }
  | { ok: false; response: NextResponse };

/**
 * Validates a volunteer host check-in token before calling host RPCs:
 * 1. Format check (generic 404 on empty/malformed tokens)
 * 2. Dual rate limits (per trusted proxy IP and per token hash)
 * 3. Rotated key-version check via `isKeyVersionAllowed` (generic 403)
 */
export async function validateHostTokenRequest(
  request: NextRequest,
  rawToken: string,
): Promise<HostTokenGuardResult> {
  const trimmed = rawToken.trim();
  if (!HOST_TOKEN_FORMAT_REGEX.test(trimmed)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This host link is invalid or unavailable.", code: "invalid_host_token" },
        { status: 404, headers: HOST_HEADERS },
      ),
    };
  }

  const tokenHash = hashRawToken(trimmed);
  const clientIp = getClientIp(request);

  const [ipAllowed, tokenAllowed] = await Promise.all([
    enforceRateLimit({
      key: buildIpRateLimitKey("host_ip", clientIp),
      limit: HOST_IP_LIMIT,
      windowSeconds: FIFTEEN_MINUTES_SECONDS,
    }),
    enforceRateLimit({
      key: buildHostTokenRateLimitKey("host_token", tokenHash),
      limit: HOST_TOKEN_LIMIT,
      windowSeconds: FIFTEEN_MINUTES_SECONDS,
    }),
  ]);

  if (!ipAllowed || !tokenAllowed) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Too many requests. Please wait a few minutes and try again.",
          code: "rate_limited",
        },
        { status: 429, headers: HOST_HEADERS },
      ),
    };
  }

  const admin = createSupabaseAdminClient();
  const { data: hostRow } = await admin
    .from("event_hosts")
    .select("key_version, revoked_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (!hostRow) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This host link is invalid or unavailable.", code: "invalid_host_token" },
        { status: 404, headers: HOST_HEADERS },
      ),
    };
  }

  const minKeyVersion = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  if (!isKeyVersionAllowed(hostRow.key_version, minKeyVersion) || hostRow.revoked_at) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This host link is no longer active.", code: "host_token_revoked" },
        { status: 403, headers: HOST_HEADERS },
      ),
    };
  }

  return { ok: true, tokenHash };
}

/**
 * Maps host RPC errors to generic, non-leaking human error responses with no
 * org or event metadata.
 */
export function mapHostRpcError(
  error: { code?: string; message?: string },
  routeLabel: string,
): NextResponse {
  logger.error("Host RPC failed", {
    route: routeLabel,
    pg_code: error.code ?? "unknown",
    message: error.message ?? "unknown",
  });

  const msg = error.message ?? "";
  if (msg.includes("invalid_host_token") || error.code === "P0002") {
    return NextResponse.json(
      { error: "This host link is invalid or unavailable.", code: "invalid_host_token" },
      { status: 404, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("host_token_revoked")) {
    return NextResponse.json(
      { error: "This host link is no longer active.", code: "host_token_revoked" },
      { status: 403, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("host_token_expired")) {
    return NextResponse.json(
      { error: "This host link has expired.", code: "host_token_expired" },
      { status: 403, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("host_window_closed")) {
    return NextResponse.json(
      {
        error: "Host check-in is only open from 24 hours before to 24 hours after the event.",
        code: "host_window_closed",
      },
      { status: 403, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("org_unavailable") || msg.includes("event_unavailable")) {
    return NextResponse.json(
      { error: "This host link is currently unavailable.", code: "host_unavailable" },
      { status: 403, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("walkin_limit_reached")) {
    return NextResponse.json(
      {
        error: "This host link has reached its maximum of 100 walk-in signups.",
        code: "walkin_limit_reached",
      },
      { status: 409, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("rsvp_cancelled")) {
    return NextResponse.json(
      { error: "A canceled signup cannot be checked in.", code: "rsvp_cancelled" },
      { status: 409, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("shift_cancelled")) {
    return NextResponse.json(
      { error: "This shift has been canceled.", code: "shift_cancelled" },
      { status: 409, headers: HOST_HEADERS },
    );
  }
  if (msg.includes("shift_full")) {
    return NextResponse.json(
      { error: "This shift is currently full.", code: "shift_full" },
      { status: 409, headers: HOST_HEADERS },
    );
  }
  if (error.code === "22023") {
    return NextResponse.json(
      { error: "Please check your submission and try again.", code: "validation_error" },
      { status: 400, headers: HOST_HEADERS },
    );
  }

  return NextResponse.json(
    { error: "We couldn't complete that request right now. Please try again.", code: "server_error" },
    { status: 500, headers: HOST_HEADERS },
  );
}
