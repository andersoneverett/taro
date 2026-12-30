import type { NextRequest } from "next/server";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";

const SINGLE_DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const ORGANIZER_OR_AUTH_PREFIXES = [
  "/app",
  "/admin",
  "/login",
  "/mfa",
  "/auth",
  "/me",
] as const;

export type SubdomainRouteDecision =
  | { kind: "primary" }
  | { kind: "invalid_host" }
  | { kind: "rewrite"; pathname: string; slug: string }
  | { kind: "passthrough_public_api"; slug: string }
  | { kind: "redirect_primary"; url: string }
  | { kind: "not_found" };

function parseBaseDomain(appBaseUrl: string | undefined): {
  origin: string;
  hostname: string;
  port: string;
  protocol: string;
} | null {
  if (!appBaseUrl) return null;
  try {
    const u = new URL(appBaseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return {
      origin: u.origin,
      hostname: u.hostname.toLowerCase(),
      port: u.port,
      protocol: u.protocol,
    };
  } catch {
    return null;
  }
}

function isValidSubdomainLabel(label: string): boolean {
  if (!SINGLE_DNS_LABEL_RE.test(label)) return false;
  if (label.startsWith("xn--")) return false;
  if (RESERVED_ORG_SLUGS.has(label)) return false;
  return true;
}

/**
 * Strictly parses the platform-trusted `Host` header against APP_BASE_URL.
 * NEVER reads unverified `X-Forwarded-Host`. Rejects trailing dots, unexpected
 * ports, multi-label subdomains, punycode (`xn--`), and reserved labels.
 */
export function parseTrustedHost(
  rawHostHeader: string | null | undefined,
  appBaseUrl: string | undefined,
):
  | { kind: "primary"; hostname: string }
  | { kind: "subdomain"; slug: string; hostname: string }
  | { kind: "invalid" } {
  const base = parseBaseDomain(appBaseUrl);
  if (!base) {
    return { kind: "primary", hostname: "" };
  }
  const raw = (rawHostHeader ?? "").trim();
  if (!raw || /[\s\\/@]/.test(raw)) {
    return { kind: "invalid" };
  }

  // Split optional :port carefully (reject IPv6 literals or multiple colons).
  const parts = raw.split(":");
  if (parts.length > 2) {
    return { kind: "invalid" };
  }
  const hostname = parts[0]!.toLowerCase();
  const port = parts[1] ?? "";

  if (!hostname || hostname.endsWith(".")) {
    return { kind: "invalid" };
  }

  // Unexpected port mismatch -> reject (allow empty port or exact configured port).
  if (port !== base.port) {
    // Permit standard local dev port when base hostname is localhost/127.0.0.1.
    const isLocalBase =
      base.hostname === "localhost" || base.hostname === "127.0.0.1";
    if (!isLocalBase || (port !== "" && port !== "3000")) {
      return { kind: "invalid" };
    }
  }

  if (hostname === base.hostname) {
    return { kind: "primary", hostname };
  }

  // Local dev hosts without subdomains stay primary.
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return { kind: "primary", hostname };
  }

  const suffix = `.${base.hostname}`;
  if (!hostname.endsWith(suffix)) {
    return { kind: "invalid" };
  }

  const label = hostname.slice(0, hostname.length - suffix.length);
  // Require strictly ONE DNS label (no nested a.b.baseDomain).
  if (!label || label.includes(".") || !isValidSubdomainLabel(label)) {
    return { kind: "invalid" };
  }

  return { kind: "subdomain", slug: label, hostname };
}

/**
 * Decides routing on a request given its platform-trusted Host header and pathname.
 */
export function resolveSubdomainRoute(
  rawHostHeader: string | null | undefined,
  pathname: string,
  search: string,
  appBaseUrl: string | undefined,
): SubdomainRouteDecision {
  const host = parseTrustedHost(rawHostHeader, appBaseUrl);
  if (host.kind === "primary") {
    return { kind: "primary" };
  }
  if (host.kind === "invalid") {
    return { kind: "invalid_host" };
  }

  const base = parseBaseDomain(appBaseUrl)!;
  const { slug } = host;

  // Redirect organizer/auth routes back to the primary domain (host-only cookies).
  if (
    ORGANIZER_OR_AUTH_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    return {
      kind: "redirect_primary",
      url: `${base.origin}${pathname}${search}`,
    };
  }

  // Public API guard: allow /api/public/<slug>/... WITHOUT double-prefixing,
  // and reject any /api/public/<otherSlug>/... with 404.
  if (pathname.startsWith("/api/public/")) {
    const rest = pathname.slice("/api/public/".length);
    const segEnd = rest.indexOf("/");
    const firstSeg = (segEnd === -1 ? rest : rest.slice(0, segEnd)).toLowerCase();
    if (!firstSeg || firstSeg !== slug) {
      return { kind: "not_found" };
    }
    return { kind: "passthrough_public_api", slug };
  }

  // Block all non-public APIs on campaign subdomains.
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return { kind: "not_found" };
  }

  // Allowlisted public campaign pages -> rewrite to /<slug>...
  if (pathname === "/") {
    return { kind: "rewrite", pathname: `/${slug}`, slug };
  }
  if (pathname === "/join") {
    return { kind: "rewrite", pathname: `/${slug}/join`, slug };
  }
  const eventMatch = pathname.match(/^\/events\/([0-9a-fA-F-]{36})$/);
  if (eventMatch) {
    return {
      kind: "rewrite",
      pathname: `/${slug}/events/${eventMatch[1]!}`,
      slug,
    };
  }

  // Allow tokenized public routes directly without rewriting.
  if (
    pathname.startsWith("/m/") ||
    pathname.startsWith("/h/") ||
    pathname.startsWith("/unsubscribe/")
  ) {
    return { kind: "primary" };
  }

  return { kind: "not_found" };
}

/**
 * Resolves the exact expected Turnstile hostname per surface.
 * - `primary`: must match the primary APP_BASE_URL hostname.
 * - `public_org`: accepts primary APP_BASE_URL hostname OR exact `<orgSlug>.<baseDomain>`.
 */
export function resolveExpectedTurnstileHostname(
  request: NextRequest,
  options: {
    surface: "primary" | "public_org";
    orgSlug?: string;
    appBaseUrl: string;
  },
): string | undefined {
  const base = parseBaseDomain(options.appBaseUrl);
  if (!base) return undefined;

  if (options.surface === "primary") {
    return base.hostname;
  }

  const parsed = parseTrustedHost(request.headers.get("host"), options.appBaseUrl);
  if (
    parsed.kind === "subdomain" &&
    options.orgSlug &&
    parsed.slug === options.orgSlug.toLowerCase()
  ) {
    return parsed.hostname;
  }
  return base.hostname;
}
