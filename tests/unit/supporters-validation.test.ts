import { describe, expect, it } from "vitest";
import {
  canAccessOrgFinancials,
  postLoginDestination,
  type AuthState,
  type OrgSummary,
} from "@/lib/auth/guards";
import {
  createSupporterActivitySchema,
  createSupporterSchema,
  supporterAccessRequestSchema,
  supporterDirectoryQuerySchema,
  updateMemberCapabilitiesSchema,
  updateSupporterActivitySchema,
  updateSupporterSchema,
  validateActivityOccurredOnForOrgToday,
} from "@/lib/validation/supporters";

const activeOrg: OrgSummary = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "Active Org",
  slug: "active-org",
  brand_color: "#5B3E8C",
  timezone: "America/New_York",
  logo_url: null,
  external_donate_url: null,
  status: "active",
  suspended_at: null,
};

const secondActiveOrg: OrgSummary = {
  ...activeOrg,
  id: "22222222-2222-2222-2222-222222222222",
  name: "Second Org",
  slug: "second-org",
};

const suspendedOrg: OrgSummary = {
  ...activeOrg,
  id: "33333333-3333-3333-3333-333333333333",
  name: "Suspended Org",
  slug: "suspended-org",
  status: "suspended",
  suspended_at: "2026-12-01T00:00:00Z",
};

function baseAuth(overrides: Partial<AuthState> = {}): AuthState {
  return {
    userId: "user-1",
    email: "user@example.com",
    aal: "aal1",
    hasVerifiedTotp: false,
    verifiedTotpFactorIds: [],
    isPlatformAdmin: false,
    memberships: [],
    personAccounts: [],
    requiresMfa: false,
    ...overrides,
  };
}

describe("Stage C1-2: supporter validation schemas", () => {
  it("validates createSupporterSchema and updateSupporterSchema", () => {
    const created = createSupporterSchema.safeParse({
      first_name: "  Alex  ",
      last_name: "  Rivera ",
      email: "  ALEX@Example.COM ",
      phone: " +12025550123 ",
    });
    expect(created.success).toBe(true);
    if (created.success) {
      expect(created.data).toEqual({
        first_name: "Alex",
        last_name: "Rivera",
        email: "alex@example.com",
        phone: "+12025550123",
        notes: "",
      });
    }

    expect(
      createSupporterSchema.safeParse({
        first_name: "Alex",
        last_name: "Rivera",
        email: "alex@example.com",
        notes: "x".repeat(4001),
      }).success,
    ).toBe(false);

    expect(
      updateSupporterSchema.safeParse({
        first_name: "Alex",
        last_name: "Rivera",
        phone: "",
        notes: "Updated",
      }).success,
    ).toBe(true);

    expect(
      updateSupporterSchema.safeParse({
        first_name: "Alex",
        last_name: "Rivera",
        phone: "555-1234",
      }).success,
    ).toBe(false);
  });

  it("enforces donation_pledge amount_cents, real calendar dates, and defaults on activities", () => {
    const yard = createSupporterActivitySchema.safeParse({
      activity_type: "yard_sign",
      occurred_on: "2026-12-20",
      title: "  Front lawn sign  ",
    });
    expect(yard.success).toBe(true);
    if (yard.success) {
      expect(yard.data.status).toBe("completed");
      expect(yard.data.visibility).toBe("staff_only");
      expect(yard.data.amount_cents).toBeNull();
      expect(yard.data.title).toBe("Front lawn sign");
    }

    // Non-pledge with amount_cents rejected
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "custom",
        occurred_on: "2026-12-20",
        title: "Custom",
        amount_cents: 500,
      }).success,
    ).toBe(false);

    // Pledge missing amount_cents rejected
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "donation_pledge",
        occurred_on: "2026-12-20",
        title: "Pledge",
      }).success,
    ).toBe(false);

    // Pledge with valid amount_cents passes
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "donation_pledge",
        status: "planned",
        occurred_on: "2026-12-25",
        title: "Call time pledge",
        amount_cents: 25000,
      }).success,
    ).toBe(true);

    // Impossible calendar date rejected
    expect(
      createSupporterActivitySchema.safeParse({
        activity_type: "yard_sign",
        occurred_on: "2026-02-30",
        title: "Bad date",
      }).success,
    ).toBe(false);

    // updateSupporterActivitySchema checks amount_cents when activity_type is supplied
    expect(
      updateSupporterActivitySchema.safeParse({
        activity_type: "donation_pledge",
        status: "planned",
        occurred_on: "2026-12-25",
        title: "Pledge",
        amount_cents: null,
        visibility: "staff_only",
      }).success,
    ).toBe(false);
  });

  it("checks completed occurred_on against orgToday", () => {
    expect(
      validateActivityOccurredOnForOrgToday("completed", "2026-12-22", "2026-12-22"),
    ).toEqual({ ok: true });
    expect(
      validateActivityOccurredOnForOrgToday("planned", "2026-12-25", "2026-12-22"),
    ).toEqual({ ok: true });
    expect(
      validateActivityOccurredOnForOrgToday("completed", "2026-12-23", "2026-12-22").ok,
    ).toBe(false);
  });

  it("validates directory query normalization, bounds, capabilities, and supporter access request", () => {
    const q1 = supporterDirectoryQuerySchema.parse({
      type: "portal_activated",
      search: "  jane  ",
    });
    expect(q1).toEqual({
      search: "jane",
      type: "portal",
      lapsed_days: 30,
      page: 1,
      page_size: 25,
      include_dnc: false,
      sort_by: "last_engaged",
    });

    expect(supporterDirectoryQuerySchema.safeParse({ lapsed_days: 6 }).success).toBe(
      false,
    );
    expect(supporterDirectoryQuerySchema.safeParse({ lapsed_days: 366 }).success).toBe(
      false,
    );
    expect(supporterDirectoryQuerySchema.safeParse({ page_size: 101 }).success).toBe(
      false,
    );
    expect(
      updateMemberCapabilitiesSchema.safeParse({ can_call_time: true }).success,
    ).toBe(true);
    expect(
      supporterAccessRequestSchema.safeParse({
        email: "Jane@Example.com",
        turnstile_token: "tok_123",
      }).success,
    ).toBe(true);
    expect(
      supporterAccessRequestSchema.safeParse({
        email: "Jane@Example.com",
        turnstile_token: "   ",
      }).success,
    ).toBe(false);
  });
});

describe("Stage C1-2: postLoginDestination & canAccessOrgFinancials", () => {
  it("routes supporter-only users to /app/[orgSlug]/me and keeps staff on staff routes", () => {
    const singleSupporter = baseAuth({
      personAccounts: [
        { personAccountId: "pa-1", personId: "p-1", org: activeOrg },
      ],
    });
    expect(postLoginDestination(singleSupporter)).toBe("/app/active-org/me");

    const multiSupporter = baseAuth({
      personAccounts: [
        { personAccountId: "pa-1", personId: "p-1", org: activeOrg },
        { personAccountId: "pa-2", personId: "p-2", org: secondActiveOrg },
      ],
    });
    expect(postLoginDestination(multiSupporter)).toBe("/app");

    const suspendedSupporter = baseAuth({
      personAccounts: [
        { personAccountId: "pa-3", personId: "p-3", org: suspendedOrg },
      ],
    });
    expect(postLoginDestination(suspendedSupporter)).toBe("/app");

    // Staff who also have a linked person_account still land on staff dashboard
    const staffWithPerson = baseAuth({
      memberships: [
        {
          membershipId: "m-1",
          role: "organizer",
          canCallTime: false,
          org: activeOrg,
        },
      ],
      personAccounts: [
        { personAccountId: "pa-1", personId: "p-1", org: activeOrg },
      ],
    });
    expect(postLoginDestination(staffWithPerson)).toBe("/app/active-org");

    // Open-redirect rejection
    expect(postLoginDestination(singleSupporter, "https://evil.example")).toBe(
      "/app/active-org/me",
    );
    expect(postLoginDestination(singleSupporter, "//evil.example")).toBe(
      "/app/active-org/me",
    );
    expect(postLoginDestination(singleSupporter, "/\\evil.example")).toBe(
      "/app/active-org/me",
    );
  });

  it("evaluates canAccessOrgFinancials strictly per-org with aal2", () => {
    const plainOrg = baseAuth({
      aal: "aal2",
      memberships: [
        {
          membershipId: "m-1",
          role: "organizer",
          canCallTime: false,
          org: activeOrg,
        },
      ],
    });
    expect(canAccessOrgFinancials(plainOrg, activeOrg.id)).toBe(false);

    const callTimeAal1 = baseAuth({
      aal: "aal1",
      memberships: [
        {
          membershipId: "m-2",
          role: "organizer",
          canCallTime: true,
          org: activeOrg,
        },
      ],
    });
    expect(canAccessOrgFinancials(callTimeAal1, activeOrg.id)).toBe(false);

    const callTimeAal2 = baseAuth({
      ...callTimeAal1,
      aal: "aal2",
    });
    expect(canAccessOrgFinancials(callTimeAal2, activeOrg.id)).toBe(true);
    expect(canAccessOrgFinancials(callTimeAal2, secondActiveOrg.id)).toBe(false);

    const adminAal1 = baseAuth({
      aal: "aal1",
      memberships: [
        {
          membershipId: "m-3",
          role: "admin",
          canCallTime: false,
          org: activeOrg,
        },
      ],
    });
    expect(canAccessOrgFinancials(adminAal1, activeOrg.id)).toBe(false);

    const adminAal2 = baseAuth({ ...adminAal1, aal: "aal2" });
    expect(canAccessOrgFinancials(adminAal2, activeOrg.id)).toBe(true);

    const platAal2 = baseAuth({ aal: "aal2", isPlatformAdmin: true });
    expect(canAccessOrgFinancials(platAal2, activeOrg.id)).toBe(true);
  });
});
