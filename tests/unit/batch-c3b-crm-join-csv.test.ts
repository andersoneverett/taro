import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { neutralizeCsvFormula } from "@/lib/csv";
import { buildJoinWelcomeEmailContent } from "@/lib/email/templates";
import { normalizeImportRow, parseCsvRfc4180 } from "@/lib/people/csv-import";

vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({ TURNSTILE_SECRET_KEY: "test-turnstile-secret" }),
}));

import { verifyTurnstileToken } from "@/lib/turnstile";
import {
  bulkUpdateSupportersSchema,
  logTouchWithFollowUpSchema,
  publicJoinSchema,
  segmentFilterSpecSchema,
} from "@/lib/validation/supporters";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Stage C3b-3 unit tests: CSV hardening, Action Network aliases, Turnstile, join welcome, schemas", () => {
  it("neutralizes standard, full-width, and leading-newline spreadsheet formulas while preserving E.164", () => {
    expect(neutralizeCsvFormula("=CMD()")).toBe("'=CMD()");
    expect(neutralizeCsvFormula("\n=SUM(A1:A2)")).toBe("'\n=SUM(A1:A2)");
    expect(neutralizeCsvFormula("＝HYPERLINK(1)")).toBe("'＝HYPERLINK(1)");
    expect(neutralizeCsvFormula("＋1+1")).toBe("'＋1+1");
    expect(neutralizeCsvFormula("－1")).toBe("'－1");
    expect(neutralizeCsvFormula("＠evil")).toBe("'＠evil");
    expect(neutralizeCsvFormula("+12025550123")).toBe("+12025550123");
    expect(neutralizeCsvFormula("hello")).toBe("hello");
  });

  it("maps Action Network CSV bridge aliases without clearing opt-outs", () => {
    const parsed = parseCsvRfc4180(
      "first_name,last_name,email,mobile_number,can2_user_id,email_status\nAda,Lovelace,ada@example.com,(202) 555-0123,an-123,unsubscribed\nGrace,Hopper,grace@example.com,,an-456,bounced\n",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const r1 = normalizeImportRow({
      first_name: parsed.records[0]!.first_name,
      last_name: parsed.records[0]!.last_name,
      email: parsed.records[0]!.email,
      phone: parsed.records[0]!.mobile_number,
      can2_user_id: parsed.records[0]!.can2_user_id,
      email_status: parsed.records[0]!.email_status,
    });
    expect(r1.row.phone).toBe("+12025550123");
    expect(r1.row.external_system).toBe("action_network");
    expect(r1.row.external_id).toBe("an-123");
    expect(r1.row.broadcast_opt_out).toBe(true);
    expect(r1.row.bad_email).toBeUndefined();

    const r2 = normalizeImportRow({
      first_name: parsed.records[1]!.first_name,
      last_name: parsed.records[1]!.last_name,
      email: parsed.records[1]!.email,
      uuid: parsed.records[1]!.can2_user_id,
      email_status: parsed.records[1]!.email_status,
    });
    expect(r2.row.external_system).toBe("action_network");
    expect(r2.row.external_id).toBe("an-456");
    expect(r2.row.broadcast_opt_out).toBe(false);
    expect(r2.row.bad_email).toBe(true);
  });

  it("verifies Turnstile hostname and action mismatches", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          hostname: "evil.example.com",
          action: "other_action",
        }),
        { status: 200 },
      ),
    );
    const badHost = await verifyTurnstileToken({
      token: "tok",
      expectedHostname: "app.example.org",
      expectedAction: "join",
    });
    expect(badHost.success).toBe(false);
    expect(badHost.errorCodes).toContain("hostname_mismatch");

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          hostname: "app.example.org",
          action: "wrong",
        }),
        { status: 200 },
      ),
    );
    const badAction = await verifyTurnstileToken({
      token: "tok",
      expectedHostname: "app.example.org",
      expectedAction: "join",
    });
    expect(badAction.success).toBe(false);
    expect(badAction.errorCodes).toContain("action_mismatch");
  });

  it("renders join_welcome email with volunteer copy and public hub link", () => {
    const email = buildJoinWelcomeEmailContent({
      orgName: "River Valley",
      orgSlug: "river-valley",
      appBaseUrl: "https://taro.example.org",
      recipientFirstName: "Maya",
      brandColor: "#5B3E8C",
    });
    expect(email.subject).toContain("River Valley");
    expect(email.text).toContain("https://taro.example.org/river-valley");
    expect(email.html).toContain("See upcoming shifts");
  });

  it("validates new CRM, bulk, join, and segment filter_spec schemas strictly", () => {
    expect(
      segmentFilterSpecSchema.safeParse({
        created_within_days: 7,
        rsvp_status: "no_show",
        attended_min: 3,
        followup_due_within_days: 7,
        engagement_stage: "core_leader",
      }).success,
    ).toBe(true);

    expect(
      logTouchWithFollowUpSchema.safeParse({
        title: "Check-in call",
        extra: "nope",
      }).success,
    ).toBe(false);

    expect(
      bulkUpdateSupportersSchema.safeParse({
        person_ids: [randomUUID()],
        action: "add_tags",
        tag_ids: [],
      }).success,
    ).toBe(false);

    expect(
      publicJoinSchema.safeParse({
        first_name: "Sam",
        last_name: "Lee",
        email: "sam@example.com",
        email_updates_opt_in: true,
        turnstile_token: "ok",
      }).success,
    ).toBe(true);
  });
});
