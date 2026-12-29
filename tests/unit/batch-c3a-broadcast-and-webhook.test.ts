import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBroadcastUnsubscribeUrl,
  computePostgresJsonbSha256,
  createBroadcastSchema,
  estimateDrainMinutes,
  mapBroadcastRpcError,
  renderBroadcastEmail,
  renderBroadcastMarkdownToHtml,
  renderBroadcastMarkdownToText,
} from "@/lib/email/broadcast";
import { extractBroadcastAttributionFromWebhookEvent } from "@/lib/email/webhook";
import { deriveRawToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../db/helpers";

describe("Batch C3a Stage C3a-3: Broadcast Email & Webhook Helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("Safe Markdown renderer", () => {
    it("escapes HTML first and renders paragraphs, bold, italic, bullets, and https links", () => {
      const md = [
        "Hello <script>alert(1)</script> **team** and *friends*!",
        "",
        "- First **item** with [docs](https://example.org/help?a=1&b=2)",
        "- Second item",
      ].join("\n");

      const html = renderBroadcastMarkdownToHtml(md, "#5B3E8C");
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).toContain("<strong>team</strong>");
      expect(html).toContain("<em>friends</em>");
      expect(html).toContain("<ul ");
      expect(html).toContain("<li ");
      expect(html).toContain(
        '<a href="https://example.org/help?a=1&amp;b=2" style="color:#5B3E8C;text-decoration:underline;font-weight:600;">docs</a>',
      );

      const text = renderBroadcastMarkdownToText(md);
      expect(text).toContain("team and friends");
      expect(text).toContain("docs (https://example.org/help?a=1&b=2)");
    });

    it("blocks javascript:, data:, http: links, and markdown images", () => {
      const md = [
        "[bad1](javascript:alert(1))",
        "[bad2](data:text/html,hi)",
        "[bad3](http://insecure.example.com)",
        "![tracker](https://evil.example.com/pixel.png)",
      ].join("\n");

      const html = renderBroadcastMarkdownToHtml(md);
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("<img");
      expect(html).toContain("javascript:alert(1)");
      expect(html).toContain("![tracker]");
    });
  });

  describe("renderBroadcastEmail & RFC 8058 unsubscribe", () => {
    const personId = "11111111-1111-4111-8111-111111111111";

    it("builds branded HTML/text with disclosures, CTA, and RFC 8058 headers using raw derived token", () => {
      const unsubUrl = buildBroadcastUnsubscribeUrl(
        "https://app.taro.test/",
        personId,
        1,
        TEST_TOKEN_SECRETS,
      );
      const expectedRaw = deriveRawToken({
        purpose: "unsubscribe",
        keyVersion: 1,
        rowId: personId,
        secrets: TEST_TOKEN_SECRETS,
      });
      expect(unsubUrl).toBe(
        `https://app.taro.test/unsubscribe/${expectedRaw}?scope=broadcast`,
      );

      const email = renderBroadcastEmail({
        from: "Taro <updates@taro.test>",
        to: "supporter@example.com",
        replyTo: "ops@campaign.org",
        orgName: "Neighbors for Transit",
        brandColor: "#2E6F5E",
        subject: "Big Canvass Weekend",
        previewText: "Join us Saturday morning",
        bodyMarkdown: "We need **you** on Saturday.",
        ctaLabel: "RSVP Now",
        ctaUrl: "https://campaign.org/events/sat",
        paidForBy: "Paid for by Neighbors for Transit",
        mailingAddress: "PO Box 42, Brookline MA",
        unsubscribeUrl: unsubUrl,
        isTest: false,
        tags: [{ name: "broadcast_send_id", value: "22222222-2222-4222-8222-222222222222" }],
      });

      expect(email.subject).toBe("Big Canvass Weekend");
      expect(email.headers).toEqual({
        "List-Unsubscribe": `<${unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      });
      expect(email.html).toContain("Paid for by Neighbors for Transit");
      expect(email.html).toContain("PO Box 42, Brookline MA");
      expect(email.html).toContain("RSVP Now");
      expect(email.html).toContain("Join us Saturday morning");
      expect(email.html).toContain("scope=broadcast");
      expect(email.text).toContain("RSVP Now: https://campaign.org/events/sat");
      expect(email.tags).toEqual([
        { name: "broadcast_send_id", value: "22222222-2222-4222-8222-222222222222" },
      ]);
    });

    it("renders test sends with [TEST] prefix, inert #test-unsubscribe, and no List-Unsubscribe header", () => {
      const email = renderBroadcastEmail({
        from: "Taro <updates@taro.test>",
        to: "admin@campaign.org",
        orgName: "Neighbors for Transit",
        subject: "Draft Update",
        bodyMarkdown: "Hello",
        unsubscribeUrl: "https://should-not-appear.example.com/unsub",
        isTest: true,
      });

      expect(email.subject).toBe("[TEST] Draft Update");
      expect(email.headers).toBeUndefined();
      expect(email.html).toContain('href="#test-unsubscribe"');
      expect(email.html).not.toContain("should-not-appear.example.com");
    });
  });

  describe("computePostgresJsonbSha256 & drain estimate", () => {
    it("matches Postgres jsonb::text key ordering (length then UTF-8 bytes)", () => {
      // "a" (len 1), "z" (len 1), "bb" (len 2), "activity_type" (len 13)
      const spec = {
        activity_type: "volunteer",
        bb: 2,
        z: true,
        a: ["x", "y"],
      };
      const expectedText =
        '{"a": ["x", "y"], "z": true, "bb": 2, "activity_type": "volunteer"}';
      const expectedHash = createHash("sha256")
        .update(expectedText, "utf8")
        .digest("hex");
      expect(computePostgresJsonbSha256(spec)).toBe(expectedHash);
    });

    it("computes drain ETA in 15-minute cron intervals", () => {
      expect(estimateDrainMinutes(0)).toBe(0);
      expect(estimateDrainMinutes(50)).toBe(15);
      expect(estimateDrainMinutes(75)).toBe(15);
      expect(estimateDrainMinutes(76)).toBe(30);
    });
  });

  describe("Zod v4 broadcast schemas & error mapping", () => {
    const segId = "11111111-1111-4111-8111-111111111111";
    const evId = "22222222-2222-4222-8222-222222222222";

    it("enforces paired CTA, audience exclusivity, and https:// URLs", () => {
      expect(
        createBroadcastSchema.safeParse({
          title: "Test",
          subject: "Hello",
          body_markdown: "Body",
          cta_label: "Only label",
          audience_type: "segment",
          segment_id: segId,
        }).success,
      ).toBe(false);

      expect(
        createBroadcastSchema.safeParse({
          title: "Test",
          subject: "Hello\r\nInjected",
          body_markdown: "Body",
          audience_type: "segment",
          segment_id: segId,
        }).success,
      ).toBe(false);

      expect(
        createBroadcastSchema.safeParse({
          title: "Test",
          subject: "Hello",
          body_markdown: "Body",
          cta_label: "Click",
          cta_url: "javascript:alert(1)",
          audience_type: "event_attendees",
          event_id: evId,
          event_rsvp_scope: "all_active",
        }).success,
      ).toBe(false);

      expect(
        createBroadcastSchema.safeParse({
          title: "Test",
          subject: "Hello",
          body_markdown: "Body",
          cta_label: "RSVP",
          cta_url: "https://example.org/rsvp",
          audience_type: "event_attendees",
          event_id: evId,
          event_rsvp_scope: "confirmed",
        }).success,
      ).toBe(true);
    });

    it("maps broadcast RPC errors to clean human sentences", () => {
      vi.spyOn(console, "error").mockImplementation(() => {});

      expect(
        mapBroadcastRpcError({ code: "P0001", message: "draft_modified" }, "t")
          .code,
      ).toBe("draft_modified");
      expect(
        mapBroadcastRpcError({ code: "P0001", message: "segment_modified" }, "t")
          .status,
      ).toBe(409);
      expect(
        mapBroadcastRpcError({ code: "22023", message: "empty_audience" }, "t")
          .status,
      ).toBe(400);
      expect(
        mapBroadcastRpcError(
          { code: "22023", message: "recipient_cap_exceeded" },
          "t",
        ).code,
      ).toBe("recipient_cap_exceeded");
    });
  });

  describe("extractBroadcastAttributionFromWebhookEvent", () => {
    const sendId = "33333333-3333-4333-8333-333333333333";

    it("extracts hard_bounce and complaint with both object and array tag formats", () => {
      expect(
        extractBroadcastAttributionFromWebhookEvent({
          type: "email.bounced",
          data: {
            email_id: "re_msg_123",
            bounce: { type: "Permanent" },
            tags: { broadcast_send_id: sendId },
          },
        }),
      ).toEqual({
        eventType: "hard_bounce",
        providerMessageId: "re_msg_123",
        broadcastSendId: sendId,
      });

      expect(
        extractBroadcastAttributionFromWebhookEvent({
          type: "email.complained",
          data: {
            email_id: "re_msg_456",
            tags: [{ name: "broadcast_send_id", value: sendId }],
          },
        }),
      ).toEqual({
        eventType: "complaint",
        providerMessageId: "re_msg_456",
        broadcastSendId: sendId,
      });
    });

    it("ignores transient bounces and invalid tag UUIDs", () => {
      expect(
        extractBroadcastAttributionFromWebhookEvent({
          type: "email.bounced",
          data: {
            email_id: "re_soft",
            bounce: { type: "Transient" },
            tags: { broadcast_send_id: sendId },
          },
        }),
      ).toBeNull();

      expect(
        extractBroadcastAttributionFromWebhookEvent({
          type: "email.complained",
          data: {
            tags: { broadcast_send_id: "not-a-uuid" },
          },
        }),
      ).toBeNull();
    });
  });
});
