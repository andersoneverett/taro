import { describe, expect, it } from "vitest";
import { assertSafeDemoResetTarget } from "../../scripts/lib/demo-reset-guard";

describe("assertSafeDemoResetTarget", () => {
  it("allows localhost, 127.0.0.1, and ::1 outside production", () => {
    expect(() =>
      assertSafeDemoResetTarget({
        nodeEnv: "development",
        supabaseUrl: "http://127.0.0.1:54321",
      }),
    ).not.toThrow();

    expect(() =>
      assertSafeDemoResetTarget({
        nodeEnv: "test",
        supabaseUrl: "http://localhost:54321",
      }),
    ).not.toThrow();

    expect(() =>
      assertSafeDemoResetTarget({
        nodeEnv: undefined,
        supabaseUrl: "http://[::1]:54321",
      }),
    ).not.toThrow();
  });

  it("refuses to run when NODE_ENV is production", () => {
    expect(() =>
      assertSafeDemoResetTarget({
        nodeEnv: "production",
        supabaseUrl: "http://127.0.0.1:54321",
      }),
    ).toThrow(/production/i);
  });

  it("refuses remote Supabase URLs and spoofed hostnames", () => {
    const blockedUrls = [
      "",
      undefined,
      "not-a-url",
      "ftp://localhost:54321",
      "https://abcdefghijklm.supabase.co",
      "http://localhost.evil.com:54321",
      "https://127.0.0.1.nip.io:54321",
    ];

    for (const supabaseUrl of blockedUrls) {
      expect(() =>
        assertSafeDemoResetTarget({
          nodeEnv: "development",
          supabaseUrl,
        }),
      ).toThrow(/Refusing to run db:reset:demo/);
    }
  });
});
