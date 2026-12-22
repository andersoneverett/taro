import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GET as unsubscribeGet,
  POST as unsubscribePost,
} from "@/app/unsubscribe/[token]/route";
import { drainOutboxBatch, drainSingleOutboxRow } from "@/lib/email/outbox";
import { freezeOrLoadQueuePayload } from "@/lib/email/payload-freeze";
import { processDueReminders } from "@/lib/email/reminders";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken, deriveVersionedToken } from "@/lib/tokens";
import { getServerEnv } from "@/lib/env";
import "../stage2/helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage D2 Atomic Payload Freeze, Batched Templates, Batch-Key Stability, 429 & Unsubscribe Wording", () => {
  it("freezes complete outbox payload atomically (surviving org rename, template edit & .ics DTSTAMP drift), handles concurrent race, 23h cutoff, and 429 Retry-After without burning attempts", async () => {
    const admin = createSupabaseAdminClient();
    const env = getServerEnv();
    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Freeze Original Org",
          slug: slug("bdfrz"),
          brand_color: "#14532D",
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("org_private_settings").insert({
        org_id: orgId,
        contact_email: "coord@example.com",
      });
      await admin.from("org_email_templates").insert({
        org_id: orgId,
        template_key: "confirm",
        subject_template: "Custom Welcome: {{event_title}}",
        body_template: "Hello {{first_name}} from {{org_name}}!",
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Canvass Alpha",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            address_public: true,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const shiftStart = new Date(Date.now() + 23 * 3600_000).toISOString();
      const shiftEnd = new Date(Date.now() + 25 * 3600_000).toISOString();
      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: shiftStart,
            ends_at: shiftEnd,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const personId = randomUUID();
      const unsubTok = deriveVersionedToken({
        purpose: "unsubscribe",
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        rowId: personId,
        secrets: env.tokenSecrets,
      });
      await admin.from("people").insert({
        id: personId,
        org_id: orgId,
        first_name: "Elena",
        last_name: "Rivera",
        email: `elena-${randomUUID().slice(0, 8)}@example.com`,
        unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION,
        unsubscribe_token_hash: unsubTok.tokenHash,
      });

      const manageTokenId = randomUUID();
      const manageTok = deriveVersionedToken({
        purpose: "manage",
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        rowId: manageTokenId,
        secrets: env.tokenSecrets,
      });
      await admin.from("event_manage_tokens").insert({
        id: manageTokenId,
        org_id: orgId,
        event_id: eventId,
        person_id: personId,
        key_version: env.TOKEN_SECRET_CURRENT_VERSION,
        token_hash: manageTok.tokenHash,
      });

      const outboxId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: personId,
            event_id: eventId,
            kind: "confirm",
            status: "pending",
            payload: {
              ics_method: "REQUEST",
              manage_token_id: manageTokenId,
              shift_ids: [shiftId],
              rsvp_ids: [],
              shifts: [
                {
                  shift_id: shiftId,
                  sequence: 0,
                  starts_at: shiftStart,
                  ends_at: shiftEnd,
                },
              ],
            },
          })
          .select("id")
          .single()
      ).data!.id;

      // 1. Concurrent freeze race: first-writer-wins!
      const raceId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: personId,
            event_id: eventId,
            kind: "confirm_resend",
            status: "sent",
            payload: {},
          })
          .select("id")
          .single()
      ).data!.id;

      const [winA, winB] = await Promise.all([
        freezeOrLoadQueuePayload({
          admin,
          table: "email_outbox",
          id: raceId,
          existingPayload: null,
          existingFrozenAt: null,
          buildPayload: () => ({
            from: "A <noreply@example.com>",
            to: "elena@example.com",
            subject: "Worker A",
            html: "<p>A</p>",
            text: "A",
          }),
        }),
        freezeOrLoadQueuePayload({
          admin,
          table: "email_outbox",
          id: raceId,
          existingPayload: null,
          existingFrozenAt: null,
          buildPayload: () => ({
            from: "B <noreply@example.com>",
            to: "elena@example.com",
            subject: "Worker B",
            html: "<p>B</p>",
            text: "B",
          }),
        }),
      ]);
      expect(winA.status).toBe("ready");
      expect(winB.status).toBe("ready");
      if (winA.status === "ready" && winB.status === "ready") {
        expect(winA.payload).toEqual(winB.payload);
      }

      // 2. Attempt 1 returns HTTP 500 -> payload is frozen with custom template & #14532D brand color.
      const capturedBodies: string[] = [];
      const capturedKeys: string[] = [];
      let callCount = 0;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails") {
          callCount += 1;
          capturedBodies.push(String(init?.body));
          capturedKeys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
          if (callCount === 1) {
            return new Response("transient error", { status: 500 });
          }
          if (callCount === 2) {
            return new Response("rate limited", {
              status: 429,
              headers: { "Retry-After": "0" },
            });
          }
          return new Response(JSON.stringify({ id: "re_frozen_ok" }), { status: 200 });
        }
        return originalFetch(input, init);
      });

      const run1 = await drainSingleOutboxRow(outboxId, {
        throttleMs: 0,
        maxRetryDelayMs: 50,
      });
      expect(run1.failed).toBe(1);
      expect(capturedBodies[0]).toContain("Custom Welcome: Canvass Alpha");
      expect(capturedBodies[0]).toContain("background: #14532D;");
      expect(capturedBodies[0]).toContain("attachments");

      // Rename org + edit template + wait > 1s so .ics DTSTAMP would drift if regenerated.
      await admin.from("orgs").update({ name: "Renamed Org" }).eq("id", orgId);
      await admin
        .from("org_email_templates")
        .update({ subject_template: "CHANGED SUBJECT {{event_title}}" })
        .eq("org_id", orgId)
        .eq("template_key", "confirm");
      await new Promise((r) => setTimeout(r, 1100));

      // Attempt 2 hits HTTP 429 -> releases claim WITHOUT burning attempt_count (stays at 1)!
      const run2 = await drainSingleOutboxRow(outboxId, {
        throttleMs: 0,
        maxRetryDelayMs: 50,
      });
      expect(run2.failed).toBe(1);
      const { data: after429 } = await admin
        .from("email_outbox")
        .select("attempt_count, status")
        .eq("id", outboxId)
        .single();
      expect(after429).toEqual({ attempt_count: 1, status: "failed" });

      // Attempt 3 succeeds with BYTE-IDENTICAL JSON body and identical Idempotency-Key.
      const run3 = await drainSingleOutboxRow(outboxId, {
        throttleMs: 0,
        maxRetryDelayMs: 50,
      });
      expect(run3.sent).toBe(1);
      expect(capturedKeys[0]).toBe(`outbox-${outboxId}`);
      expect(capturedKeys[2]).toBe(`outbox-${outboxId}`);
      expect(capturedBodies[2]).toBe(capturedBodies[0]);

      // 3. Frozen row older than 23h transitions to status = 'unknown' without calling Resend.
      const expiredId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: personId,
            event_id: eventId,
            kind: "confirm",
            status: "failed",
            attempt_count: 1,
            payload: {},
            rendered_payload: {
              from: "AllPolitics <noreply@example.com>",
              to: "elena@example.com",
              subject: "Expired",
              html: "<p>Expired</p>",
              text: "Expired",
            },
            payload_frozen_at: new Date(Date.now() - 24 * 3600_000).toISOString(),
          })
          .select("id")
          .single()
      ).data!.id;

      const callsBefore = callCount;
      const runExp = await drainOutboxBatch(25, { throttleMs: 0 });
      expect(runExp.unknown).toBeGreaterThanOrEqual(1);
      expect(callCount).toBe(callsBefore);
      const { data: expAfter } = await admin
        .from("email_outbox")
        .select("status, last_error")
        .eq("id", expiredId)
        .single();
      expect(expAfter).toEqual({
        status: "unknown",
        last_error: "idempotency_window_expired",
      });

      // 4. Updated /unsubscribe/[token] wording covers reminders + post-shift follow-ups.
      const rawUnsub = deriveRawToken({
        purpose: "unsubscribe",
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        rowId: personId,
        secrets: env.tokenSecrets,
      });
      const getRes = await unsubscribeGet(
        new NextRequest(`http://localhost:3000/unsubscribe/${rawUnsub}`),
        { params: Promise.resolve({ token: rawUnsub }) },
      );
      expect(getRes.status).toBe(200);
      const getHtml = await getRes.text();
      expect(getHtml).toContain("automated shift reminders and post-shift follow-up emails");
      expect(getHtml).toContain("essential RSVP confirmations and cancellation notices");

      const postRes = await unsubscribePost(
        new NextRequest(`http://localhost:3000/unsubscribe/${rawUnsub}`, {
          method: "POST",
        }),
        { params: Promise.resolve({ token: rawUnsub }) },
      );
      expect(postRes.status).toBe(200);
      const postHtml = await postRes.text();
      expect(postHtml).toContain(
        "automated shift reminders or post-shift follow-up emails",
      );
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });

  it("preserves deterministic reminder batch_key/batch_position across retries, defers incomplete reclaimed batches, and handles HTTP 429", async () => {
    const admin = createSupabaseAdminClient();
    const env = getServerEnv();
    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch Key Org",
          slug: slug("bdrbk"),
          brand_color: "#2E6F5E",
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("org_private_settings").insert({
        org_id: orgId,
        contact_email: "rem@example.com",
      });
      await admin.from("org_email_templates").insert({
        org_id: orgId,
        template_key: "reminder_24h",
        subject_template: "Custom 24h: {{event_title}}",
        body_template: "See you at {{shift_time}}, {{first_name}}!",
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Reminder Rally",
            event_type: "phonebank",
            location_type: "virtual",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const startsAt = new Date(Date.now() + 23 * 3600_000).toISOString();
      const endsAt = new Date(Date.now() + 25 * 3600_000).toISOString();
      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: startsAt,
            ends_at: endsAt,
            capacity: 20,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const p1Id = randomUUID();
      const p2Id = randomUUID();
      for (const [id, first] of [
        [p1Id, "Alice"],
        [p2Id, "Bob"],
      ] as const) {
        const tok = deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
          rowId: id,
          secrets: env.tokenSecrets,
        });
        await admin.from("people").insert({
          id,
          org_id: orgId,
          first_name: first,
          last_name: "Test",
          email: `${first.toLowerCase()}-${randomUUID().slice(0, 6)}@example.com`,
          unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION,
          unsubscribe_token_hash: tok.tokenHash,
        });
      }

      await admin.from("rsvps").insert([
        { org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: p1Id, status: "confirmed" },
        { org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: p2Id, status: "confirmed" },
      ]);

      for (const pid of [p1Id, p2Id]) {
        const mTokId = randomUUID();
        const mTok = deriveVersionedToken({
          purpose: "manage",
          keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
          rowId: mTokId,
          secrets: env.tokenSecrets,
        });
        await admin.from("event_manage_tokens").insert({
          id: mTokId,
          org_id: orgId,
          event_id: eventId,
          person_id: pid,
          key_version: env.TOKEN_SECRET_CURRENT_VERSION,
          token_hash: mTok.tokenHash,
        });
      }

      const batchPayloads: string[] = [];
      const batchKeys: string[] = [];
      let callNum = 0;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails/batch") {
          callNum += 1;
          batchPayloads.push(String(init?.body));
          batchKeys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
          if (callNum === 1) {
            return new Response("batch error", { status: 500 });
          }
          if (callNum === 2) {
            return new Response("batch rate limit", {
              status: 429,
              headers: { "Retry-After": "0" },
            });
          }
          const parsed = JSON.parse(String(init?.body)) as unknown[];
          return new Response(
            JSON.stringify({ data: parsed.map((_, i) => ({ id: `rb_${i}` })) }),
            { status: 200 },
          );
        }
        return originalFetch(input, init);
      });

      // Attempt 1: freezes both rows with same batch_key + batch_position 0/1, fails HTTP 500.
      const res1 = await processDueReminders(200, { maxRetryDelayMs: 50 });
      expect(res1.failed).toBe(2);
      expect(batchPayloads[0]).toContain("Custom 24h: Reminder Rally");
      expect(batchPayloads[0]).toContain("background: #2E6F5E;");

      // Mutate org name & template before retry.
      await admin.from("orgs").update({ name: "Renamed Rem Org" }).eq("id", orgId);
      await admin
        .from("org_email_templates")
        .update({ subject_template: "CHANGED {{event_title}}" })
        .eq("org_id", orgId)
        .eq("template_key", "reminder_24h");

      // Incomplete reclaimed batch_key (batchSize = 1 on 2-member frozen batch) MUST defer without sending!
      const callsBeforePartial = callNum;
      const partialRes = await processDueReminders(1, { maxRetryDelayMs: 50 });
      expect(partialRes.claimed).toBe(1);
      expect(callNum).toBe(callsBeforePartial);

      // Both rows should still have attempt_count = 1 (deferred without burning an attempt).
      const { data: afterDefer } = await admin
        .from("reminder_sends")
        .select("attempt_count, batch_key")
        .eq("org_id", orgId);
      expect(afterDefer?.map((r) => r.attempt_count)).toEqual([1, 1]);
      expect(afterDefer?.[0]?.batch_key).toBe(batchKeys[0]);
      expect(afterDefer?.[1]?.batch_key).toBe(batchKeys[0]);

      // Attempt 2: full batch reclaimed, hits HTTP 429 -> does not burn attempt_count!
      const res2 = await processDueReminders(200, { maxRetryDelayMs: 50 });
      expect(res2.failed).toBe(2);
      const { data: after429 } = await admin
        .from("reminder_sends")
        .select("attempt_count")
        .eq("org_id", orgId);
      expect(after429?.map((r) => r.attempt_count)).toEqual([1, 1]);

      // Attempt 3: succeeds with BYTE-IDENTICAL batch payload & identical batch_key!
      const res3 = await processDueReminders(200, { maxRetryDelayMs: 50 });
      expect(res3.sent).toBe(2);
      expect(batchKeys[2]).toBe(batchKeys[0]);
      expect(batchPayloads[2]).toBe(batchPayloads[0]);
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
