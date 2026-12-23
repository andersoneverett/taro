import { ZodError } from "zod";
import { logger } from "@/lib/logger";

export interface MappedApiError {
  status: number;
  error: string;
  code: string;
}

interface PostgresLikeError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

/**
 * Maps Postgres / PostgREST / RPC errors to safe, human-readable sentences.
 * Always logs the underlying database error server-side; never leaks raw SQL,
 * constraint names, or internal RPC text to clients.
 */
export function mapPostgresError(
  err: PostgresLikeError,
  context: { route: string; fallbackMessage?: string },
): MappedApiError {
  const pgCode = err.code ?? "unknown";
  logger.error("Database/RPC error", {
    route: context.route,
    pg_code: pgCode,
    message: err.message ?? "unknown",
  });

  switch (pgCode) {
    case "P0002":
      return {
        status: 404,
        error: "That record could not be found or is no longer available.",
        code: "not_found",
      };
    case "23505":
      return {
        status: 409,
        error: "A matching record already exists.",
        code: "conflict",
      };
    case "23503":
      return {
        status: 400,
        error: "One of the selected items is no longer available.",
        code: "invalid_reference",
      };
    case "22P02":
    case "23514":
    case "23502":
      return {
        status: 400,
        error: "Please check the information you entered and try again.",
        code: "invalid_input",
      };
    case "42501":
      return {
        status: 403,
        error: "You don't have permission to perform this action.",
        code: "forbidden",
      };
    default:
      return {
        status: 500,
        error:
          context.fallbackMessage ??
          "Something went wrong while saving your changes. Please try again.",
        code: "server_error",
      };
  }
}

const RAW_ZOD_DEFAULT_PATTERNS = [
  /^Expected\s+\w+,\s+received\s+\w+/i,
  /^Invalid\s+input/i,
  /^Required$/i,
  /^Invalid\s+enum\s+value/i,
  /^Invalid\s+literal\s+value/i,
  /^Unrecognized\s+key/i,
];

/**
 * Converts a ZodError into a concise, human-readable sentence without leaking
 * raw Zod default phrasing (e.g., "Expected string, received undefined").
 */
export function humanizeZodError(
  error: ZodError,
  fallback = "Please check the highlighted fields and try again.",
): string {
  const first = error.issues[0];
  if (!first) {
    return fallback;
  }
  const msg = first.message?.trim();
  if (!msg) {
    return fallback;
  }
  if (RAW_ZOD_DEFAULT_PATTERNS.some((pattern) => pattern.test(msg))) {
    const field = first.path[first.path.length - 1];
    if (typeof field === "string" && field.length > 0) {
      const friendlyField = field.replace(/_/g, " ");
      return `Please enter a valid ${friendlyField}.`;
    }
    return fallback;
  }
  return msg;
}

/**
 * Safe catch-all for unexpected errors in API routes: logs raw details
 * server-side and returns a clean human sentence.
 */
export function humanizeApiError(
  err: unknown,
  context: { route: string; fallbackMessage?: string },
): MappedApiError {
  if (err instanceof ZodError) {
    return {
      status: 400,
      error: humanizeZodError(err),
      code: "validation_error",
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  logger.error("Unhandled API error", {
    route: context.route,
    message,
  });
  return {
    status: 500,
    error:
      context.fallbackMessage ??
      "Something went wrong on our end. Please try again in a moment.",
    code: "server_error",
  };
}
