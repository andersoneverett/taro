import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  parseServerEnv,
} from "@/lib/env";

const HEX_KEY_V1 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const HEX_KEY_V2 =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

function validEnv(): Record<string, string> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-test-key",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key-super-secret",
    TOKEN_SECRETS_JSON: JSON.stringify({ "1": HEX_KEY_V1, "2": HEX_KEY_V2 }),
    TOKEN_SECRET_CURRENT_VERSION: "2",
    TOKEN_SECRET_MIN_VERSION: "1",
    RATE_LIMIT_SALT: "test-rate-limit-salt-16-chars",
    RESEND_API_KEY: "re_test_key_super_secret",
    RESEND_WEBHOOK_SECRET: "whsec_test_secret_super_secret",
    TURNSTILE_SECRET_KEY: "turnstile-secret-value",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "turnstile-site-key",
    CRON_SECRET: "cron-secret-at-least-16-chars",
    ERROR_TRACKING_DSN: "https://public@o0.ingest.sentry.io/0",
    APP_BASE_URL: "http://localhost:3000",
  };
}

describe("parseServerEnv", () => {
  it("parses all 14 required environment variables cleanly", () => {
    const parsed = parseServerEnv(validEnv());

    expect(parsed.NEXT_PUBLIC_SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(parsed.TOKEN_SECRET_CURRENT_VERSION).toBe(2);
    expect(parsed.TOKEN_SECRET_MIN_VERSION).toBe(1);
    expect(parsed.tokenSecrets["1"]).toBe(HEX_KEY_V1);
    expect(parsed.tokenSecrets["2"]).toBe(HEX_KEY_V2);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.tokenSecrets)).toBe(true);
  });

  it("aggregates all missing variables in a single EnvValidationError", () => {
    try {
      parseServerEnv({});
      expect.fail("Expected EnvValidationError");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const envError = error as EnvValidationError;
      const variables = new Set(envError.issues.map((issue) => issue.variable));

      expect(variables).toEqual(new Set(Object.keys(validEnv())));
    }
  });

  it("rejects malformed URLs and short secrets without echoing raw values", () => {
    const secretValue = "do-not-leak-this-short-secret";
    const env = validEnv();
    env.NEXT_PUBLIC_SUPABASE_URL = "ftp://bad.example.com";
    env.ERROR_TRACKING_DSN = "not-a-url";
    env.APP_BASE_URL = "javascript:alert(1)";
    env.RATE_LIMIT_SALT = "short";
    env.CRON_SECRET = "tiny";
    env.SUPABASE_SERVICE_ROLE_KEY = secretValue;

    try {
      parseServerEnv(env);
      expect.fail("Expected EnvValidationError");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const envError = error as EnvValidationError;
      const vars = envError.issues.map((i) => i.variable);

      expect(vars).toContain("NEXT_PUBLIC_SUPABASE_URL");
      expect(vars).toContain("ERROR_TRACKING_DSN");
      expect(vars).toContain("APP_BASE_URL");
      expect(vars).toContain("RATE_LIMIT_SALT");
      expect(vars).toContain("CRON_SECRET");
      expect(envError.message).not.toContain(secretValue);
      expect(envError.message).not.toContain("short");
      expect(envError.message).not.toContain("tiny");
      expect(envError.message).not.toContain("javascript:alert(1)");
    }
  });

  it("rejects invalid TOKEN_SECRETS_JSON shapes and non-64-hex secrets", () => {
    const badCases = [
      "{not json",
      "[]",
      "{}",
      JSON.stringify({ "0": HEX_KEY_V1 }),
      JSON.stringify({ "1": "too-short" }),
      JSON.stringify({ "1": "z".repeat(64) }),
    ];

    for (const rawJson of badCases) {
      const env = validEnv();
      env.TOKEN_SECRETS_JSON = rawJson;
      expect(() => parseServerEnv(env)).toThrow(EnvValidationError);
    }
  });

  it("never echoes TOKEN_SECRETS_JSON secret values on validation errors", () => {
    const leakedCandidate = "abcdef0123456789".repeat(4);
    const env = validEnv();
    env.TOKEN_SECRETS_JSON = JSON.stringify({ "1": leakedCandidate });
    env.TOKEN_SECRET_CURRENT_VERSION = "2";
    env.TOKEN_SECRET_MIN_VERSION = "3";

    try {
      parseServerEnv(env);
      expect.fail("Expected EnvValidationError");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const envError = error as EnvValidationError;
      expect(envError.message).not.toContain(leakedCandidate);
      expect(envError.message).toContain("TOKEN_SECRET_MIN_VERSION");
      expect(envError.message).toContain("TOKEN_SECRET_CURRENT_VERSION");
    }
  });
});
