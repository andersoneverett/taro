import { z } from "zod";

export interface EnvValidationIssue {
  variable: string;
  message: string;
}

export class EnvValidationError extends Error {
  public readonly issues: ReadonlyArray<EnvValidationIssue>;

  constructor(issues: ReadonlyArray<EnvValidationIssue>) {
    const details = issues
      .map((issue) => `  - ${issue.variable}: ${issue.message}`)
      .join("\n");
    super(`Invalid or missing server environment variables:\n${details}`);
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

const positiveIntKeyRegex = /^[1-9]\d*$/;
const hex64Regex = /^[0-9a-fA-F]{64}$/;

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, "is required")
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "must be a valid http:// or https:// URL" },
  );

const nonEmptyStringSchema = z.string().trim().min(1, "is required");

const min16StringSchema = z
  .string()
  .trim()
  .min(16, "must be at least 16 characters");

const positiveVersionStringSchema = z
  .string()
  .trim()
  .regex(positiveIntKeyRegex, "must be a positive integer")
  .transform((value) => Number.parseInt(value, 10));

const tokenSecretsJsonSchema = z
  .string()
  .trim()
  .min(1, "is required")
  .superRefine((value, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must be valid JSON",
      });
      return;
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'must be a JSON object mapping positive integer versions to 64-hex secrets (e.g. {"1":"<64-hex>"})',
      });
      return;
    }

    const entries = Object.entries(parsed);
    if (entries.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must contain at least one versioned secret entry",
      });
      return;
    }

    for (const [key, secret] of entries) {
      if (!positiveIntKeyRegex.test(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `version key "${key}" must be a positive integer string`,
        });
      }
      if (typeof secret !== "string" || !hex64Regex.test(secret)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `secret for version "${key}" must be a 64-character hexadecimal string`,
        });
      }
    }
  })
  .transform((value) => JSON.parse(value) as Record<string, string>);

const serverEnvSchema = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: httpUrlSchema,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: nonEmptyStringSchema,
    SUPABASE_SERVICE_ROLE_KEY: nonEmptyStringSchema,
    TOKEN_SECRETS_JSON: tokenSecretsJsonSchema,
    TOKEN_SECRET_CURRENT_VERSION: positiveVersionStringSchema,
    TOKEN_SECRET_MIN_VERSION: positiveVersionStringSchema,
    RATE_LIMIT_SALT: min16StringSchema,
    RESEND_API_KEY: nonEmptyStringSchema,
    RESEND_WEBHOOK_SECRET: nonEmptyStringSchema,
    TURNSTILE_SECRET_KEY: nonEmptyStringSchema,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: nonEmptyStringSchema,
    CRON_SECRET: min16StringSchema,
    ERROR_TRACKING_DSN: httpUrlSchema,
    APP_BASE_URL: httpUrlSchema,
  })
  .superRefine((env, ctx) => {
    if (env.TOKEN_SECRET_MIN_VERSION > env.TOKEN_SECRET_CURRENT_VERSION) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TOKEN_SECRET_MIN_VERSION"],
        message:
          "must be less than or equal to TOKEN_SECRET_CURRENT_VERSION",
      });
    }

    if (
      !Object.prototype.hasOwnProperty.call(
        env.TOKEN_SECRETS_JSON,
        String(env.TOKEN_SECRET_CURRENT_VERSION),
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TOKEN_SECRET_CURRENT_VERSION"],
        message: "referenced version is missing from TOKEN_SECRETS_JSON",
      });
    }

    if (
      !Object.prototype.hasOwnProperty.call(
        env.TOKEN_SECRETS_JSON,
        String(env.TOKEN_SECRET_MIN_VERSION),
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TOKEN_SECRET_MIN_VERSION"],
        message: "referenced version is missing from TOKEN_SECRETS_JSON",
      });
    }
  });

export interface ServerEnv {
  readonly NEXT_PUBLIC_SUPABASE_URL: string;
  readonly NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
  readonly SUPABASE_SERVICE_ROLE_KEY: string;
  readonly tokenSecrets: Readonly<Record<string, string>>;
  readonly TOKEN_SECRET_CURRENT_VERSION: number;
  readonly TOKEN_SECRET_MIN_VERSION: number;
  readonly RATE_LIMIT_SALT: string;
  readonly RESEND_API_KEY: string;
  readonly RESEND_WEBHOOK_SECRET: string;
  readonly TURNSTILE_SECRET_KEY: string;
  readonly NEXT_PUBLIC_TURNSTILE_SITE_KEY: string;
  readonly CRON_SECRET: string;
  readonly ERROR_TRACKING_DSN: string;
  readonly APP_BASE_URL: string;
}

export function parseServerEnv(
  rawEnv: Record<string, string | undefined>,
): ServerEnv {
  const normalizedInput: Record<string, string> = {
    NEXT_PUBLIC_SUPABASE_URL: rawEnv.NEXT_PUBLIC_SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: rawEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    SUPABASE_SERVICE_ROLE_KEY: rawEnv.SUPABASE_SERVICE_ROLE_KEY ?? "",
    TOKEN_SECRETS_JSON: rawEnv.TOKEN_SECRETS_JSON ?? "",
    TOKEN_SECRET_CURRENT_VERSION: rawEnv.TOKEN_SECRET_CURRENT_VERSION ?? "",
    TOKEN_SECRET_MIN_VERSION: rawEnv.TOKEN_SECRET_MIN_VERSION ?? "",
    RATE_LIMIT_SALT: rawEnv.RATE_LIMIT_SALT ?? "",
    RESEND_API_KEY: rawEnv.RESEND_API_KEY ?? "",
    RESEND_WEBHOOK_SECRET: rawEnv.RESEND_WEBHOOK_SECRET ?? "",
    TURNSTILE_SECRET_KEY: rawEnv.TURNSTILE_SECRET_KEY ?? "",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: rawEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
    CRON_SECRET: rawEnv.CRON_SECRET ?? "",
    ERROR_TRACKING_DSN: rawEnv.ERROR_TRACKING_DSN ?? "",
    APP_BASE_URL: rawEnv.APP_BASE_URL ?? "",
  };

  const result = serverEnvSchema.safeParse(normalizedInput);
  if (!result.success) {
    // Emit only variable names and validation reasons — never raw env values.
    const issues: EnvValidationIssue[] = result.error.issues.map((issue) => ({
      variable: String(issue.path[0] ?? "UNKNOWN"),
      message: issue.message,
    }));
    throw new EnvValidationError(issues);
  }

  return Object.freeze({
    NEXT_PUBLIC_SUPABASE_URL: result.data.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: result.data.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: result.data.SUPABASE_SERVICE_ROLE_KEY,
    tokenSecrets: Object.freeze({ ...result.data.TOKEN_SECRETS_JSON }),
    TOKEN_SECRET_CURRENT_VERSION: result.data.TOKEN_SECRET_CURRENT_VERSION,
    TOKEN_SECRET_MIN_VERSION: result.data.TOKEN_SECRET_MIN_VERSION,
    RATE_LIMIT_SALT: result.data.RATE_LIMIT_SALT,
    RESEND_API_KEY: result.data.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: result.data.RESEND_WEBHOOK_SECRET,
    TURNSTILE_SECRET_KEY: result.data.TURNSTILE_SECRET_KEY,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: result.data.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    CRON_SECRET: result.data.CRON_SECRET,
    ERROR_TRACKING_DSN: result.data.ERROR_TRACKING_DSN,
    APP_BASE_URL: result.data.APP_BASE_URL,
  });
}

let cachedEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (cachedEnv === null) {
    cachedEnv = parseServerEnv(process.env);
  }
  return cachedEnv;
}

export function resetServerEnvCache(): void {
  cachedEnv = null;
}
