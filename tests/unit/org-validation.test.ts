import { describe, expect, it } from "vitest";
import {
  RESERVED_ORG_SLUGS,
  brandColorSchema,
  createOrgSchema,
  optionalHttpsUrlSchema,
  orgSlugSchema,
  sanitizeNextPath,
  timezoneSchema,
} from "@/lib/validation/org";

describe("Stage 2 org validation schemas", () => {
  it("accepts valid slugs and rejects invalid formats and all reserved slugs", () => {
    expect(orgSlugSchema.parse("maple-valley")).toBe("maple-valley");
    expect(orgSlugSchema.parse("  Ward-4-Coalition  ")).toBe("ward-4-coalition");

    for (const bad of ["a", "-lead", "trail-", "has space", "has_underscore", "xn--puny", "a".repeat(64)]) {
      expect(orgSlugSchema.safeParse(bad).success, `should reject ${bad}`).toBe(false);
    }

    expect(RESERVED_ORG_SLUGS.size).toBe(29);
    for (const reserved of RESERVED_ORG_SLUGS) {
      expect(
        orgSlugSchema.safeParse(reserved).success,
        `should reject reserved slug ${reserved}`,
      ).toBe(false);
    }
  });

  it("validates 6-digit hex brand_color and normalizes uppercase", () => {
    expect(brandColorSchema.parse("#5b3e8c")).toBe("#5B3E8C");
    expect(brandColorSchema.safeParse("5B3E8C").success).toBe(false);
    expect(brandColorSchema.safeParse("#5B3").success).toBe(false);
    expect(brandColorSchema.safeParse("purple").success).toBe(false);
  });

  it("validates IANA timezones via Intl.supportedValuesOf", () => {
    expect(timezoneSchema.parse("America/New_York")).toBe("America/New_York");
    expect(timezoneSchema.parse("America/Los_Angeles")).toBe("America/Los_Angeles");
    expect(timezoneSchema.safeParse("Mars/Olympus_Mons").success).toBe(false);
    expect(timezoneSchema.safeParse("EST5XYZ").success).toBe(false);
  });

  it("enforces https:// on optional URLs and rejects javascript:/http:", () => {
    expect(optionalHttpsUrlSchema.parse(undefined)).toBeNull();
    expect(optionalHttpsUrlSchema.parse("")).toBeNull();
    expect(optionalHttpsUrlSchema.parse("  ")).toBeNull();
    expect(optionalHttpsUrlSchema.parse("https://example.org/logo.png")).toBe(
      "https://example.org/logo.png",
    );
    expect(optionalHttpsUrlSchema.safeParse("http://example.org/logo.png").success).toBe(false);
    expect(optionalHttpsUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);
  });

  it("validates full createOrgSchema payload", () => {
    const parsed = createOrgSchema.safeParse({
      name: "Oakridge Campaign",
      slug: "oakridge-2026",
      brand_color: "#2e6f5e",
      timezone: "America/Chicago",
      contact_email: "CONTACT@EXAMPLE.COM",
      first_admin_email: "ADMIN@EXAMPLE.COM",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.brand_color).toBe("#2E6F5E");
      expect(parsed.data.contact_email).toBe("contact@example.com");
      expect(parsed.data.first_admin_email).toBe("admin@example.com");
    }
  });

  it("prevents open redirects in sanitizeNextPath", () => {
    expect(sanitizeNextPath("/app/maple-valley")).toBe("/app/maple-valley");
    expect(sanitizeNextPath("/admin?tab=orgs")).toBe("/admin?tab=orgs");
    expect(sanitizeNextPath("//evil.com")).toBe("/app");
    expect(sanitizeNextPath("https://evil.com")).toBe("/app");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/app");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/app");
    expect(sanitizeNextPath("/app\r\nSet-Cookie: evil=1")).toBe("/app");
    expect(sanitizeNextPath(null, "/admin")).toBe("/admin");
  });
});
