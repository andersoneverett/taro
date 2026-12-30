const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const MANAGE_TOKEN_PATH_REGEX = /\/m\/[A-Za-z0-9_-]+/g;
const UNSUBSCRIBE_TOKEN_PATH_REGEX = /\/unsubscribe\/[A-Za-z0-9_-]+/g;
const HOST_API_TOKEN_PATH_REGEX = /\/api\/host\/[A-Za-z0-9_-]+/g;
const HOST_TOKEN_PATH_REGEX = /\/h\/[A-Za-z0-9_-]+/g;
// Matches E.164 (+12025550123) and common US phone formats ((202) 555-0123, 202-555-0123, 202.555.0123)
const PHONE_REGEX =
  /(?:\+[1-9]\d{6,14}|\(\d{3}\)\s?\d{3}[-.\s]\d{4}|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/g;

const SENSITIVE_KEY_REGEX =
  /email|phone|token|secret|password|authorization|cookie/i;

export function scrubPiiString(value: string): string {
  return value
    .replace(MANAGE_TOKEN_PATH_REGEX, "/m/[REDACTED]")
    .replace(UNSUBSCRIBE_TOKEN_PATH_REGEX, "/unsubscribe/[REDACTED]")
    .replace(HOST_API_TOKEN_PATH_REGEX, "/api/host/[REDACTED]")
    .replace(HOST_TOKEN_PATH_REGEX, "/h/[REDACTED]")
    .replace(EMAIL_REGEX, "[REDACTED_EMAIL]")
    .replace(PHONE_REGEX, "[REDACTED_PHONE]");
}

function scrubPiiInternal(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    return scrubPiiString(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (typeof value !== "object") {
    return String(value);
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubPiiString(value.message),
      stack: value.stack ? scrubPiiString(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubPiiInternal(item, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_REGEX.test(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = scrubPiiInternal(entry, seen);
    }
  }
  return output;
}

export function scrubPii(value: unknown): unknown {
  return scrubPiiInternal(value, new WeakSet<object>());
}

type LogLevel = "info" | "warn" | "error";

function emitLog(
  level: LogLevel,
  message: string,
  context?: Record<string, unknown>,
): void {
  const entry = {
    level,
    timestamp: new Date().toISOString(),
    message: scrubPiiString(message),
    ...(context ? { context: scrubPii(context) } : {}),
  };
  const serialized = JSON.stringify(entry);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
}

export const logger = {
  info(message: string, context?: Record<string, unknown>): void {
    emitLog("info", message, context);
  },
  warn(message: string, context?: Record<string, unknown>): void {
    emitLog("warn", message, context);
  },
  error(message: string, context?: Record<string, unknown>): void {
    emitLog("error", message, context);
  },
};
