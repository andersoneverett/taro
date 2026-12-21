import { describe, expect, it } from "vitest";
import { buildSaltedRateLimitKey } from "@/lib/rate-limit";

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
});
