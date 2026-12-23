import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { requestAccessSchema } from "@/lib/validation/request-access";

const ROOT = path.resolve(__dirname, "../..");

function readFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 6 — Homepage conversion, request-access, demo link, and supporter sign-in", () => {
  it("validates request-access submissions with human error messages and max bounds", () => {
    const valid = requestAccessSchema.safeParse({
      name: "Jordan Rivera",
      email: "JORDAN@CAMPAIGN.ORG",
      organization: "Friends of Maple Valley",
      race_or_office: "City Council",
      message: "Launching our weekend canvass next month.",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.email).toBe("jordan@campaign.org");
    }

    expect(
      requestAccessSchema.safeParse({
        name: "A",
        email: "bad-email",
        organization: "X",
      }).success,
    ).toBe(false);

    expect(
      requestAccessSchema.safeParse({
        name: "Jordan Rivera",
        email: "jordan@campaign.org",
        organization: "Friends of Maple Valley",
        message: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });

  it("homepage leads with Request access, links hero example card to demo org, has sticky header and legal footer links", () => {
    const home = readFile("src/app/page.tsx");

    expect(home).toContain("sticky top-0");
    expect(home).toContain('href="/request-access"');
    expect(home).toContain('href="/maple-valley-neighbors"');
    expect(home).toContain('href="/privacy"');
    expect(home).toContain('href="/terms"');
    expect(home).toContain("City council and school board races");
    expect(home).toContain("Supporter CRM");
    expect(home).toContain("Call Time");
    expect(home).toContain("Invite-only pilot access");
  });

  it("provides /request-access, /privacy, /terms, and /api/public/request-access routes", () => {
    for (const rel of [
      "src/app/request-access/page.tsx",
      "src/app/api/public/request-access/route.ts",
      "src/app/privacy/page.tsx",
      "src/app/terms/page.tsx",
      "src/components/supporter-access-form.tsx",
    ]) {
      expect(existsSync(path.join(ROOT, rel)), `Missing ${rel}`).toBe(true);
    }
  });

  it("wires demo RSVP notice and supporter-access UI entry points on /login and public org page", () => {
    const rsvpForm = readFile("src/components/public-rsvp-form.tsx");
    const loginPage = readFile("src/app/login/page.tsx");
    const publicOrgPage = readFile("src/app/[orgSlug]/page.tsx");

    expect(rsvpForm).toContain("Demo — RSVPs are not saved");
    expect(rsvpForm).toContain("disabled={submitting || isDemo}");
    expect(loginPage).toContain("Back to Taro home");
    expect(loginPage).toContain("SupporterAccessForm");
    expect(loginPage).toContain('href="/privacy"');
    expect(publicOrgPage).toContain("SupporterAccessForm");
  });
});
