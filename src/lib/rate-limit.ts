import { createHash, createHmac, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const FIFTEEN_MINUTES_SECONDS = 15 * 60;
export const RSVP_IP_LIMIT = 10;
export const RSVP_ORG_EMAIL_LIMIT = 5;
export const MANAGE_IP_LIMIT = 20;
export const SUPPORTER_ACCESS_IP_LIMIT = 10;
export const SUPPORTER_ACCESS_ORG_EMAIL_LIMIT = 5;
export const HOST_IP_LIMIT = 60;
export const HOST_TOKEN_LIMIT = 120;
export const JOIN_IP_LIMIT = 10;
export const JOIN_ORG_EMAIL_LIMIT = 5;

export function getClientIp(request: NextRequest): string {
  // Prefer Vercel's edge-overwritten header when present so clients cannot spoof X-Forwarded-For.
  const vercelForwarded = request.headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  if (process.env.NODE_ENV !== "production") {
    return "127.0.0.1";
  }
  // In production, never collapse headerless requests into a single shared 127.0.0.1 bucket.
  const ua = request.headers.get("user-agent")?.trim() ?? "";
  const lang = request.headers.get("accept-language")?.trim() ?? "";
  const chUa = request.headers.get("sec-ch-ua")?.trim() ?? "";
  if (ua || lang || chUa) {
    const fp = createHash("sha256")
      .update(`${ua}|${lang}|${chUa}`, "utf8")
      .digest("hex")
      .slice(0, 24);
    return `no-ip:${fp}`;
  }
  return `no-ip-anon:${randomUUID()}`;
}

export function getTurnstileRemoteIp(clientIp: string): string | undefined {
  return clientIp.startsWith("no-ip") ? undefined : clientIp;
}

/**
 * Produces a salted HMAC-SHA256 rate-limit bucket key so raw IPs and emails
 * are never stored in Postgres `rate_limits`.
 */
export function buildSaltedRateLimitKey(
  scope: string,
  identifier: string,
  salt: string,
): string {
  const normalized = identifier.trim().toLowerCase();
  const digest = createHmac("sha256", salt)
    .update(`${scope}|${normalized}`, "utf8")
    .digest("hex");
  return `rl:${scope}:${digest}`;
}

export function buildIpRateLimitKey(scope: string, ip: string): string {
  return buildSaltedRateLimitKey(scope, ip, getServerEnv().RATE_LIMIT_SALT);
}

export function buildHostTokenRateLimitKey(
  scope: string,
  tokenHash: string,
): string {
  return buildSaltedRateLimitKey(
    scope,
    tokenHash,
    getServerEnv().RATE_LIMIT_SALT,
  );
}

export function buildOrgEmailRateLimitKey(
  scope: string,
  orgId: string,
  email: string,
): string {
  return buildSaltedRateLimitKey(
    scope,
    `${orgId}|${email.trim().toLowerCase()}`,
    getServerEnv().RATE_LIMIT_SALT,
  );
}

export async function enforceRateLimit(params: {
  key: string;
  limit: number;
  windowSeconds: number;
}): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("check_and_increment_rate_limit", {
    p_key: params.key,
    p_limit: params.limit,
    p_window_seconds: params.windowSeconds,
  });

  if (error) {
    throw new Error(`Rate limit RPC failed: ${error.message}`);
  }
  return Boolean(data);
}
