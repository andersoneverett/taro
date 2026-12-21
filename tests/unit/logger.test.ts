import { describe, expect, it } from "vitest";
import { scrubPii, scrubPiiString } from "@/lib/logger";

describe("PII scrubber", () => {
  it("redacts emails, phone numbers, and /m/ and /unsubscribe/ tokens in strings", () => {
    const raw =
      "Sent to alice.smith@example.com (+12025550123 and (202) 555-0199) link https://app.example.org/m/AbCdEf_123-456 and /unsubscribe/ZyXwVu_987-654";

    const scrubbed = scrubPiiString(raw);
    expect(scrubbed).not.toContain("alice.smith@example.com");
    expect(scrubbed).not.toContain("+12025550123");
    expect(scrubbed).not.toContain("(202) 555-0199");
    expect(scrubbed).not.toContain("AbCdEf_123-456");
    expect(scrubbed).not.toContain("ZyXwVu_987-654");
    expect(scrubbed).toContain("[REDACTED_EMAIL]");
    expect(scrubbed).toContain("[REDACTED_PHONE]");
    expect(scrubbed).toContain("/m/[REDACTED]");
    expect(scrubbed).toContain("/unsubscribe/[REDACTED]");
  });

  it("redacts sensitive object keys and preserves safe metadata", () => {
    const scrubbed = scrubPii({
      orgId: "11111111-1111-4111-8111-111111111111",
      email: "bob@example.com",
      phone: "+12025550142",
      manageToken: "secret-token",
      note: "Failed for carol@example.com",
      nested: {
        authorization: "Bearer abc",
        count: 3,
      },
    }) as Record<string, unknown>;

    expect(scrubbed.orgId).toBe("11111111-1111-4111-8111-111111111111");
    expect(scrubbed.email).toBe("[REDACTED]");
    expect(scrubbed.phone).toBe("[REDACTED]");
    expect(scrubbed.manageToken).toBe("[REDACTED]");
    expect(scrubbed.note).toBe("Failed for [REDACTED_EMAIL]");
    expect((scrubbed.nested as Record<string, unknown>).authorization).toBe(
      "[REDACTED]",
    );
    expect((scrubbed.nested as Record<string, unknown>).count).toBe(3);
  });
});
