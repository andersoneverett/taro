import { describe, expect, it } from "vitest";
import { parseRetryAfterSeconds } from "@/lib/email/resend";
import {
  DEFAULT_EMAIL_BRAND_COLOR,
  DEFAULT_EMAIL_TEMPLATES,
  renderFollowupEmailContent,
  validateTemplateTokens,
} from "@/lib/email/template-renderer";
import {
  buildOutboxEmailContent,
  buildReminderEmailContent,
  type OutboxKind,
} from "@/lib/email/templates";
import {
  parseUpsertEmailTemplate,
  previewEmailTemplateSchema,
  updateEmailSettingsSchema,
} from "@/lib/validation/email-templates";

const SHIFT_1 = {
  shift_id: "11111111-1111-4111-8111-111111111111",
  sequence: 0,
  starts_at: "2027-01-10T15:00:00.000Z",
  ends_at: "2027-01-10T17:00:00.000Z",
};

const SHIFT_2 = {
  shift_id: "22222222-2222-4222-8222-222222222222",
  sequence: 1,
  starts_at: "2027-01-10T18:00:00.000Z",
  ends_at: "2027-01-10T20:00:00.000Z",
};

const ALL_OUTBOX_KINDS: readonly OutboxKind[] = [
  "confirm",
  "confirm_resend",
  "rsvp_changed",
  "rsvp_cancelled",
  "shift_changed",
  "shift_cancelled",
  "event_cancelled",
];

describe("Stage D2 Email Template Renderer, Validation & Taro Snapshots", () => {
  it("renders Taro-branded defaults (including #5B3E8C and Powered by Taro) across all 9 existing kinds for in-person and virtual variants", () => {
    for (const variant of ["in_person", "virtual"] as const) {
      const addressText = variant === "in_person" ? "123 Main St" : null;
      const joinUrl =
        variant === "virtual" ? "https://meet.example.com/abc" : null;

      for (const kind of ALL_OUTBOX_KINDS) {
        const rendered = buildOutboxEmailContent({
          kind,
          orgName: "Maple Valley Neighbors",
          eventTitle: "Weekend Canvass",
          timeZone: "America/New_York",
          recipientFirstName: "Ada",
          addressText,
          joinUrl,
          shifts: [SHIFT_1],
          cancelledShifts: kind === "rsvp_changed" ? [SHIFT_2] : [],
          manageUrl: "https://app.example.com/m/tok123",
          brandColor: "#00AA55", // MUST be ignored on no-override V0.1 path!
          customTemplate: null,
        });

        // No-override default path keeps #5B3E8C intact unconditionally.
        expect(rendered.html).toContain("background: #5B3E8C;");
        expect(rendered.html).not.toContain("#00AA55");
        expect({ kind, variant, ...rendered }).toMatchSnapshot();
      }

      for (const rKind of ["24h", "2h"] as const) {
        const rendered = buildReminderEmailContent({
          kind: rKind,
          orgName: "Maple Valley Neighbors",
          eventTitle: "Weekend Canvass",
          timeZone: "America/New_York",
          recipientFirstName: "Ada",
          startsAt: SHIFT_1.starts_at,
          endsAt: SHIFT_1.ends_at,
          addressText,
          joinUrl,
          manageUrl: "https://app.example.com/m/tok123",
          unsubscribeUrl: "https://app.example.com/unsubscribe/unsub123",
          brandColor: "#00AA55", // MUST be ignored on no-override V0.1 path!
          customTemplate: null,
        });

        expect(rendered.html).toContain("background: #5B3E8C;");
        expect(rendered.html).not.toContain("#00AA55");
        expect({ kind: rKind, variant, ...rendered }).toMatchSnapshot();
      }
    }
  });

  it("validates per-kind token allowlists, rejects unknown tokens, unclosed delimiters, newlines, and oversized inputs", () => {
    // Valid defaults pass for every editable key.
    for (const [key, tpl] of Object.entries(DEFAULT_EMAIL_TEMPLATES)) {
      const parsed = parseUpsertEmailTemplate(
        key as keyof typeof DEFAULT_EMAIL_TEMPLATES,
        tpl,
      );
      expect(parsed.success, `Default template for ${key} must be valid`).toBe(
        true,
      );
    }

    // Unknown token rejected.
    expect(
      parseUpsertEmailTemplate("confirm", {
        subjectTemplate: "Hi {{unknown_var}}",
        bodyTemplate: "Valid body",
      }).success,
    ).toBe(false);

    // Cross-kind token rejected (shift_time not allowed on confirm).
    expect(
      parseUpsertEmailTemplate("confirm", {
        subjectTemplate: "Confirmed: {{event_title}}",
        bodyTemplate: "Starts at {{shift_time}}",
      }).success,
    ).toBe(false);

    // Unclosed / stray delimiters rejected.
    expect(validateTemplateTokens("confirm", "Hello {{first_name")).toMatchObject({
      ok: false,
      hasUnclosedDelimiters: true,
    });
    expect(validateTemplateTokens("confirm", "Hello first_name}}")).toMatchObject({
      ok: false,
      hasUnclosedDelimiters: true,
    });

    // Subject newlines rejected.
    expect(
      parseUpsertEmailTemplate("reminder_24h", {
        subjectTemplate: "Line 1\nLine 2",
        bodyTemplate: "Body",
      }).success,
    ).toBe(false);
    expect(
      parseUpsertEmailTemplate("reminder_24h", {
        subjectTemplate: "Line 1\rLine 2",
        bodyTemplate: "Body",
      }).success,
    ).toBe(false);

    // Oversized subject / body rejected.
    expect(
      parseUpsertEmailTemplate("confirm", {
        subjectTemplate: "a".repeat(161),
        bodyTemplate: "Valid",
      }).success,
    ).toBe(false);
    expect(
      parseUpsertEmailTemplate("confirm", {
        subjectTemplate: "Valid",
        bodyTemplate: "b".repeat(4001),
      }).success,
    ).toBe(false);

    // Preview & settings schemas.
    expect(
      previewEmailTemplateSchema.safeParse({
        templateKey: "post_shift_thanks",
        subjectTemplate: "Thanks {{first_name}}!",
        bodyTemplate: "Great job at {{event_title}}. {{events_url}}",
      }).success,
    ).toBe(true);
    expect(
      updateEmailSettingsSchema.safeParse({
        postShiftFollowupsEnabled: true,
        weeklyDigestEnabled: false,
      }).success,
    ).toBe(true);
    expect(
      updateEmailSettingsSchema.safeParse({
        postShiftFollowupsEnabled: "yes",
        weeklyDigestEnabled: false,
      }).success,
    ).toBe(false);
  });

  it("escapes 100% HTML/XSS, applies org.brand_color on custom overrides & follow-ups, and preserves non-removable system blocks", () => {
    const customConfirm = buildOutboxEmailContent({
      kind: "confirm",
      orgName: "River <City> & Co",
      eventTitle: 'Door Knock "A"',
      timeZone: "America/New_York",
      recipientFirstName: "<script>alert(1)</script>",
      addressText: "42 Oak Ave",
      joinUrl: "https://meet.example.com/room",
      shifts: [SHIFT_1],
      manageUrl: "https://app.example.com/m/abc",
      brandColor: "#14532D",
      customTemplate: {
        subject_template: "Welcome {{first_name}} to {{event_title}}! {{bad}}",
        body_template:
          "Line 1 with <img src=x onerror=alert(1)>\nLine 2\n\nSecond paragraph for {{first_name}} at {{location}}.",
      },
    });

    // Unrecognized token renders as "" defensively.
    expect(customConfirm.subject).not.toContain("{{bad}}");
    // 100% HTML escaped — zero raw tags.
    expect(customConfirm.html).not.toContain("<script>");
    expect(customConfirm.html).not.toContain("<img ");
    expect(customConfirm.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(customConfirm.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(customConfirm.html).toContain("Line 2</p>");
    // Brand color applied on customized template.
    expect(customConfirm.html).toContain("background: #14532D;");
    // Non-removable blocks preserved.
    expect(customConfirm.html).toContain("42 Oak Ave");
    expect(customConfirm.html).toContain("https://meet.example.com/room");
    expect(customConfirm.html).toContain("Manage RSVP");

    const customReminder = buildReminderEmailContent({
      kind: "24h",
      orgName: "River City",
      eventTitle: "Phonebank",
      timeZone: "America/New_York",
      recipientFirstName: "Grace",
      startsAt: SHIFT_1.starts_at,
      endsAt: SHIFT_1.ends_at,
      addressText: null,
      joinUrl: "https://meet.example.com/pb",
      manageUrl: "https://app.example.com/m/rem",
      unsubscribeUrl: "https://app.example.com/unsubscribe/u1",
      brandColor: "#FDE047", // light yellow -> dark ink contrast
      customTemplate: {
        subject_template: "See you tomorrow, {{first_name}}",
        body_template: "Shift time: {{shift_time}}\nLocation: {{location}}",
      },
    });

    expect(customReminder.html).toContain("background: #FDE047;");
    expect(customReminder.html).toContain("color: #1B1426;");
    expect(customReminder.html).toContain("Manage RSVP");
    expect(customReminder.html).toContain(
      "https://app.example.com/unsubscribe/u1",
    );
    expect(customReminder.html).toContain("https://meet.example.com/pb");

    const followup = renderFollowupEmailContent({
      kind: "post_shift_thanks",
      orgName: "River City",
      brandColor: "invalid-hex", // falls back to default brand color
      eventTitle: "Sunday Canvass",
      shiftTime: "Sun, Jan 10, 10:00 AM",
      recipientFirstName: "Sam",
      eventsUrl: "https://app.example.com/river-city",
      unsubscribeUrl: "https://app.example.com/unsubscribe/u2",
      customTemplate: null,
    });
    expect(followup.html).toContain(`background: ${DEFAULT_EMAIL_BRAND_COLOR};`);
    expect(followup.html).toContain("See upcoming shifts");
    expect(followup.html).toContain("https://app.example.com/unsubscribe/u2");
  });

  it("parses Retry-After headers (integer seconds and HTTP-date)", () => {
    expect(parseRetryAfterSeconds("5")).toBe(5);
    expect(parseRetryAfterSeconds("0")).toBe(0);
    expect(parseRetryAfterSeconds(null)).toBeUndefined();
    expect(parseRetryAfterSeconds("not-a-date")).toBeUndefined();

    const nowMs = Date.parse("2026-12-22T12:00:00.000Z");
    const futureDate = new Date(nowMs + 8_000).toUTCString();
    expect(parseRetryAfterSeconds(futureDate, nowMs)).toBe(8);
    const pastDate = new Date(nowMs - 5_000).toUTCString();
    expect(parseRetryAfterSeconds(pastDate, nowMs)).toBe(0);
  });
});
