import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildSaltedRateLimitKey,
  getClientIp,
  getTurnstileRemoteIp,
} from "@/lib/rate-limit";

describe("salted rate-limit keys", () => {
  const salt = "test-rate-limit-salt-123456";

  it("never embeds raw IPs or emails in the generated key", () => {
    const ipKey = buildSaltedRateLimitKey("rsvp_ip", "203.0.113.42", salt);
    const emailKey = buildSaltedRateLimitKey(
      "rsvp_email",
      "org-1|alice@example.com",
      salt,
    );

    expect(ipKey).not.toContain("203.0.113.42");
    expect(emailKey).not.toContain("alice@example.com");
    expect(ipKey).toMatch(/^rl:rsvp_ip:[0-9a-f]{64}$/);
    expect(emailKey).toMatch(/^rl:rsvp_email:[0-9a-f]{64}$/);
  });

  it("isolates buckets across scopes, salts, and normalized inputs", () => {
    const a1 = buildSaltedRateLimitKey("rsvp_email", "org-1|Alice@Example.com", salt);
    const a2 = buildSaltedRateLimitKey("rsvp_email", "org-1|alice@example.com", salt);
    const otherScope = buildSaltedRateLimitKey("manage_ip", "org-1|alice@example.com", salt);
    const otherSalt = buildSaltedRateLimitKey("rsvp_email", "org-1|alice@example.com", "different-salt-123456");

    expect(a1).toBe(a2);
    expect(a1).not.toBe(otherScope);
    expect(a1).not.toBe(otherSalt);
  });

  it("prefers x-vercel-forwarded-for and avoids shared 127.0.0.1 fallback in production", () => {
    const reqWithVercel = new NextRequest("https://example.com/api/test", {
      headers: {
        "x-vercel-forwarded-for": "198.51.100.9, 10.0.0.1",
        "x-forwarded-for": "203.0.113.5",
      },
    });
    expect(getClientIp(reqWithVercel)).toBe("198.51.100.9");
    expect(getTurnstileRemoteIp("198.51.100.9")).toBe("198.51.100.9");

    vi.stubEnv("NODE_ENV", "production");
    try {
      const reqA = new NextRequest("https://example.com/api/test", {
        headers: { "user-agent": "BrowserA/1.0", "accept-language": "en-US" },
      });
      const reqB = new NextRequest("https://example.com/api/test", {
        headers: { "user-agent": "BrowserB/2.0", "accept-language": "es-MX" },
      });
      const ipA = getClientIp(reqA);
      const ipB = getClientIp(reqB);
      expect(ipA).not.toBe("127.0.0.1");
      expect(ipA).toMatch(/^no-ip:/);
      expect(ipA).not.toBe(ipB);
      expect(getTurnstileRemoteIp(ipA)).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
