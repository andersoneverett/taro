import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderWeeklyDigestEmail } from "@/lib/email/weekly-digest";
import {
  buildDigestUnsubscribeToken,
  verifyDigestUnsubscribeToken,
} from "@/lib/tokens";
import { computeWinPlanSummary } from "@/lib/win-plan";

const SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "2": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
};

describe("Stage D3 digest unsubscribe tokens & digest renderer", () => {
  it("builds and verifies signed ${orgId}.${keyVersion}.${mac} tokens without throwing on truncated/malformed MACs", () => {
    const orgId = randomUUID();
    const token = buildDigestUnsubscribeToken({
      orgId,
      keyVersion: 2,
      secrets: SECRETS,
    });

    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe(orgId);
    expect(parts[1]).toBe("2");

    expect(
      verifyDigestUnsubscribeToken({
        token,
        secrets: SECRETS,
        minKeyVersion: 1,
      }),
    ).toEqual({ ok: true, orgId, keyVersion: 2 });

    // Truncated MAC MUST return invalid_signature cleanly (no RangeError from timingSafeEqual).
    const truncated = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, 10)}`;
    expect(
      verifyDigestUnsubscribeToken({
        token: truncated,
        secrets: SECRETS,
        minKeyVersion: 1,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Padded MAC also returns invalid_signature without throwing.
    expect(
      verifyDigestUnsubscribeToken({
        token: `${token}extra`,
        secrets: SECRETS,
        minKeyVersion: 1,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Swapped orgId fails signature verification.
    expect(
      verifyDigestUnsubscribeToken({
        token: `${randomUUID()}.2.${parts[2]}`,
        secrets: SECRETS,
        minKeyVersion: 1,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Revoked keyVersion (< minKeyVersion) rejected.
    expect(
      verifyDigestUnsubscribeToken({
        token: buildDigestUnsubscribeToken({ orgId, keyVersion: 1, secrets: SECRETS }),
        secrets: SECRETS,
        minKeyVersion: 2,
      }),
    ).toEqual({ ok: false, reason: "revoked_version" });

    // Malformed shapes rejected.
    for (const bad of ["", "not-a-token", "a.b", "not-uuid.1.mac", `${orgId}.0.mac`, `${orgId}.abc.mac`]) {
      expect(
        verifyDigestUnsubscribeToken({
          token: bad,
          secrets: SECRETS,
          minKeyVersion: 1,
        }),
      ).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("renders HTML-escaped weekly digest with brand_color contrast, unconfigured prompt, and zero volunteer PII", () => {
    const baseStats = {
      aggregates: {
        today_date: "2026-12-22",
        totals: { volunteers_attended: 12, attempts: 240, contacts: 60, support_ids: 24 },
        calibration_totals: {
          attempts: 240,
          contacts: 60,
          support_ids: 24,
          contacts_with_volunteers: 60,
          volunteers_with_positive: 12,
        },
        rolling_14d: { contacts: 30, support_ids: 12, volunteers_attended_for_pace: 6 },
        underfilled_shifts: [
          {
            shift_id: randomUUID(),
            event_id: randomUUID(),
            event_title: '<img src=x onerror=alert(1)> Door Knock',
            starts_at: "2026-12-24T15:00:00.000Z",
            ends_at: "2026-12-24T17:00:00.000Z",
            capacity: 10,
            taken_spots: 2,
          },
        ],
        captain_candidate_count: 3,
        captain_candidates: [],
      },
      win_plan_configured: false,
      win_plan_settings: null,
      last_7d_field_log: {
        entries_count: 2,
        volunteers_attended: 5,
        attempts: 100,
        contacts: 25,
        support_ids: 10,
      },
      upcoming_7d: { events_count: 1, shift_count: 2, confirmed_rsvp_count: 6 },
    };

    const unconfigured = renderWeeklyDigestEmail({
      orgName: "River <script>alert(1)</script> Org",
      orgSlug: "river-org",
      timeZone: "America/New_York",
      brandColor: "#FDE047",
      isoWeek: "2026-W52",
      dashboardUrl: "https://app.example.com/app/river-org",
      unsubscribeUrl: "https://app.example.com/unsubscribe/digest/tok",
      stats: baseStats,
      winPlanSummary: null,
    });

    expect(unconfigured.html).not.toContain("<script>");
    expect(unconfigured.html).not.toContain("<img ");
    expect(unconfigured.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(unconfigured.html).toContain("Set up your Win Plan");
    expect(unconfigured.html).toContain("background: #FDE047;");
    expect(unconfigured.html).toContain("color: #1B1426;");
    expect(unconfigured.text).toContain("Captain Candidates (2+ distinct attended shifts): 3");

    const configuredSettings = {
      electionDate: "2027-03-01",
      campaignStartDate: null,
      registeredVoters: 40000,
      expectedTurnoutPct: 0.3,
      winThresholdPct: 0.52,
      baselineSupportPct: 0.42,
      targetContactRate: 0.22,
      targetSupportIdRate: 0.35,
      targetContactsPerShift: 20,
      supportIdBuffer: 1.15,
    };
    const summary = computeWinPlanSummary({
      settings: configuredSettings,
      totals: { volunteersAttended: 12, attempts: 240, contacts: 60, supportIds: 24 },
      calibrationTotals: {
        attempts: 240,
        contacts: 60,
        supportIds: 24,
        contactsWithVolunteers: 60,
        volunteersWithPositive: 12,
      },
      rolling14d: { contacts: 30, supportIds: 12, volunteersAttendedForPace: 6 },
      todayDate: "2026-12-22",
    });

    const configured = renderWeeklyDigestEmail({
      orgName: "River Org",
      orgSlug: "river-org",
      timeZone: "America/New_York",
      brandColor: "#2E6F5E",
      isoWeek: "2026-W52",
      dashboardUrl: "https://app.example.com/app/river-org",
      unsubscribeUrl: "https://app.example.com/unsubscribe/digest/tok",
      stats: { ...baseStats, win_plan_configured: true },
      winPlanSummary: summary,
    });
    expect(configured.html).toContain(summary.paceHealth);
    expect(configured.html).toContain(summary.requiredContacts.toLocaleString());
    expect(configured.html).toContain("operational planning estimates");
  });
});
