import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  extractSuppressionsFromWebhookEvent,
  verifyResendWebhookSignature,
} from "@/lib/email/webhook";

const rawKey = Buffer.from("super-secret-svix-signing-key-32b");
const secret = `whsec_${rawKey.toString("base64")}`;

function sign(svixId: string, svixTimestamp: string, rawBody: string): string {
  return createHmac("sha256", rawKey)
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, "utf8")
    .digest("base64");
}

describe("Resend Svix webhook verification & suppression extraction", () => {
  it("accepts valid signature and multiple space-separated v1 signatures", () => {
    const body = JSON.stringify({ type: "email.complained", data: { to: ["a@example.com"] } });
    const svixId = "msg_123";
    const ts = 1_750_000_000;
    const goodSig = sign(svixId, String(ts), body);

    const single = verifyResendWebhookSignature({
      rawBody: body,
      secret,
      nowSeconds: ts + 10,
      headers: {
        svixId,
        svixTimestamp: String(ts),
        svixSignature: `v1,${goodSig}`,
      },
    });
    expect(single.valid).toBe(true);

    const multi = verifyResendWebhookSignature({
      rawBody: body,
      secret,
      nowSeconds: ts + 10,
      headers: {
        svixId,
        svixTimestamp: String(ts),
        svixSignature: `v1,invalidSigHere== v1,${goodSig}`,
      },
    });
    expect(multi.valid).toBe(true);
  });

  it("rejects missing headers, tampered payloads, and expired timestamps", () => {
    const body = JSON.stringify({ type: "email.bounced", data: { to: ["b@example.com"] } });
    const svixId = "msg_456";
    const ts = 1_750_000_000;
    const goodSig = sign(svixId, String(ts), body);

    expect(
      verifyResendWebhookSignature({
        rawBody: body,
        secret,
        nowSeconds: ts,
        headers: { svixId: null, svixTimestamp: String(ts), svixSignature: `v1,${goodSig}` },
      }).valid,
    ).toBe(false);

    expect(
      verifyResendWebhookSignature({
        rawBody: `${body} `,
        secret,
        nowSeconds: ts,
        headers: { svixId, svixTimestamp: String(ts), svixSignature: `v1,${goodSig}` },
      }).valid,
    ).toBe(false);

    expect(
      verifyResendWebhookSignature({
        rawBody: body,
        secret,
        nowSeconds: ts + 301,
        headers: { svixId, svixTimestamp: String(ts), svixSignature: `v1,${goodSig}` },
      }),
    ).toEqual({ valid: false, reason: "timestamp_out_of_tolerance" });
  });

  it("extracts hard bounces and complaints while ignoring transient soft bounces", () => {
    expect(
      extractSuppressionsFromWebhookEvent({
        type: "email.bounced",
        data: {
          to: ["HardBounce@Example.com", "hardbounce@example.com"],
          bounce: { type: "Permanent" },
        },
      }),
    ).toEqual([{ email: "hardbounce@example.com", reason: "hard_bounce" }]);

    expect(
      extractSuppressionsFromWebhookEvent({
        type: "email.bounced",
        data: {
          to: ["soft@example.com"],
          bounce: { type: "Transient" },
        },
      }),
    ).toEqual([]);

    expect(
      extractSuppressionsFromWebhookEvent({
        type: "email.bounced",
        data: { to: ["legacy@example.com"] },
      }),
    ).toEqual([{ email: "legacy@example.com", reason: "hard_bounce" }]);

    expect(
      extractSuppressionsFromWebhookEvent({
        type: "email.complained",
        data: { to: ["Spam@Example.com"] },
      }),
    ).toEqual([{ email: "spam@example.com", reason: "complaint" }]);

    expect(
      extractSuppressionsFromWebhookEvent({
        type: "email.delivered",
        data: { to: ["ok@example.com"] },
      }),
    ).toEqual([]);
  });
});
