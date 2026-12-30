import { scrubPii, scrubPiiString } from "@/lib/logger";

export interface SentryLikeEvent {
  request?: {
    url?: string;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
    headers?: Record<string, unknown>;
  };
  breadcrumbs?: Array<{
    message?: string;
    data?: Record<string, unknown>;
  }>;
  extra?: Record<string, unknown>;
  user?: {
    email?: string;
    ip_address?: string;
    id?: string;
  };
  [key: string]: unknown;
}

const SENSITIVE_HEADER_KEYS = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "x-api-key",
  "x-supabase-auth",
  "proxy-authorization",
]);

/**
 * Redacts raw tokens in `/m/<tok>`, `/h/<tok>`, `/unsubscribe/<tok>`, and
 * `/unsubscribe/digest/<tok>` URL paths and strips query strings.
 */
export function scrubSensitiveUrl(rawUrl: string): string {
  const withoutQuery = rawUrl.split("?")[0]!.split("#")[0]!;
  return withoutQuery
    .replace(/(\/m\/)[^/\s]+/gi, "$1[REDACTED]")
    .replace(/(\/h\/)[^/\s]+/gi, "$1[REDACTED]")
    .replace(/(\/unsubscribe\/digest\/)[^/\s]+/gi, "$1[REDACTED]")
    .replace(/(\/unsubscribe\/)[^/\s]+/gi, "$1[REDACTED]")
    .replace(/(\/api\/manage\/)[^/\s]+/gi, "$1[REDACTED]")
    .replace(/(\/api\/host\/)[^/\s]+/gi, "$1[REDACTED]");
}

/**
 * Sentry `beforeSend` scrubber ensuring zero PII, cookies, auth headers,
 * request bodies, query strings, or capability tokens ever leave the server.
 */
export function scrubSentryEvent<T extends SentryLikeEvent>(event: T): T {
  const cloned = { ...event };

  if (cloned.request) {
    const req = { ...cloned.request };
    if (typeof req.url === "string") {
      req.url = scrubPiiString(scrubSensitiveUrl(req.url));
    }
    delete req.query_string;
    delete req.data;
    delete req.cookies;
    if (req.headers && typeof req.headers === "object") {
      const cleanHeaders: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) {
          cleanHeaders[k] = "[REDACTED]";
        } else if (typeof v === "string") {
          cleanHeaders[k] = scrubPiiString(v);
        } else {
          cleanHeaders[k] = v;
        }
      }
      req.headers = cleanHeaders;
    }
    cloned.request = req;
  }

  if (cloned.user) {
    cloned.user = {
      ...(cloned.user.id ? { id: cloned.user.id } : {}),
    };
  }

  if (Array.isArray(cloned.breadcrumbs)) {
    cloned.breadcrumbs = cloned.breadcrumbs.map((b) => ({
      ...b,
      ...(typeof b.message === "string"
        ? { message: scrubPiiString(scrubSensitiveUrl(b.message)) }
        : {}),
      ...(b.data && typeof b.data === "object"
        ? { data: scrubPii(b.data) as Record<string, unknown> }
        : {}),
    }));
  }

  if (cloned.extra && typeof cloned.extra === "object") {
    cloned.extra = scrubPii(cloned.extra) as Record<string, unknown>;
  }

  return cloned;
}
