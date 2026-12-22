import { createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as cronPost } from "@/app/api/cron/reminders/route";
import { POST as webhookPost } from "@/app/api/webhooks/resend/route";
import { processDueReminders } from "@/lib/email/reminders";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken, deriveVersionedToken } from "@/lib/tokens";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function buildSvixHeaders(rawBody: string, secret: string, tsOverride?: number) {
  const base64Key = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(base64Key, "base64");
  const svixId = `msg_${randomUUID().slice(0, 8)}`;
  const svixTimestamp = String(tsOverride ?? Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "Content-Type": "application/json",
    "svix-id": svixId,
    "svix-timestamp": svixTimestamp,
    "svix-signature": `v1,${sig}`,
  };
}

describe("Stage 5 reminder cron, batch chunking, leases/retries & Resend webhooks", () => {
  it("rejects unauthorized cron requests and enforces Svix webhook signatures + hard/soft bounce suppression", async () => {
    const admin = createSupabaseAdminClient();

    // 1. Cron rejects missing and wrong Bearer secrets.
    const unauth1 = await cronPost(
      new NextRequest("http://localhost:3000/api/cron/reminders", { method: "POST" }),
    );
    expect(unauth1.status).toBe(401);

    const unauth2 = await cronPost(
      new NextRequest("http://localhost:3000/api/cron/reminders", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret-value" },
      }),
    );
    expect(unauth2.status).toBe(401);

    // 2. Resend webhook verifies Svix signatures & populates email_suppressions.
    const webhookSecret = process.env.RESEND_WEBHOOK_SECRET!;
    const hardEmail = `hard-${randomUUID()}@example.com`.toLowerCase();
    const softEmail = `soft-${randomUUID()}@example.com`.toLowerCase();
    const complaintEmail = `comp-${randomUUID()}@example.com`.toLowerCase();

    try {
      const badBody = JSON.stringify({ type: "email.bounced", data: { to: [hardEmail] } });
      const badWebhookRes = await webhookPost(
        new NextRequest("http://localhost:3000/api/webhooks/resend", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "svix-id": "msg_bad",
            "svix-timestamp": String(Math.floor(Date.now() / 1000)),
            "svix-signature": "v1,AAAAAAAAAAAAAAAA",
          },
          body: badBody,
        }),
      );
      expect(badWebhookRes.status).toBe(401);

      const hardBody = JSON.stringify({
        type: "email.bounced",
        data: { to: [hardEmail.toUpperCase()], bounce: { type: "Permanent" } },
      });
      const hardRes = await webhookPost(
        new NextRequest("http://localhost:3000/api/webhooks/resend", {
          method: "POST",
          headers: buildSvixHeaders(hardBody, webhookSecret),
          body: hardBody,
        }),
      );
      expect(hardRes.status).toBe(200);

      const softBody = JSON.stringify({
        type: "email.bounced",
        data: { to: [softEmail], bounce: { type: "Transient" } },
      });
      const softRes = await webhookPost(
        new NextRequest("http://localhost:3000/api/webhooks/resend", {
          method: "POST",
          headers: buildSvixHeaders(softBody, webhookSecret),
          body: softBody,
        }),
      );
      expect(softRes.status).toBe(200);

      const compBody = JSON.stringify({
        type: "email.complained",
        data: { to: [complaintEmail] },
      });
      const compRes = await webhookPost(
        new NextRequest("http://localhost:3000/api/webhooks/resend", {
          method: "POST",
          headers: buildSvixHeaders(compBody, webhookSecret),
          body: compBody,
        }),
      );
      expect(compRes.status).toBe(200);

      const { data: rows } = await admin
        .from("email_suppressions")
        .select("email, reason")
        .in("email", [hardEmail, softEmail, complaintEmail]);

      expect(rows).toContainEqual({ email: hardEmail, reason: "hard_bounce" });
      expect(rows).toContainEqual({ email: complaintEmail, reason: "complaint" });
      expect(rows?.find((r) => r.email === softEmail)).toBeUndefined();
    } finally {
      await admin
        .from("email_suppressions")
        .delete()
        .in("email", [hardEmail, softEmail, complaintEmail]);
    }
  });

  it("prunes expired rate_limits, claims 24h & 2h reminders, respects opt-out/suppression, chunks >100 attachment-free batches with rebuilt tokens & RFC 8058 headers, and retries/marks unknown", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s5rem");
    const secrets = JSON.parse(process.env.TOKEN_SECRETS_JSON!) as Record<string, string>;
    const suppressedEmail = `s5remsupp-${randomUUID()}@example.com`.toLowerCase();
    const expiredRateKey = `test_expired_${randomUUID()}`;
    const activeRateKey = `test_active_${randomUUID()}`;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 5 Reminders Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("rate_limits").insert([
        {
          key: expiredRateKey,
          count: 5,
          window_expires_at: new Date(Date.now() - 60_000).toISOString(),
        },
        {
          key: activeRateKey,
          count: 1,
          window_expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      ]);

      await admin.from("email_suppressions").insert({
        email: suppressedEmail,
        reason: "complaint",
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Reminder Rally",
            event_type: "meeting",
            location_type: "in_person",
            address_text: "500 Plaza Ave",
            address_public: true,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const now = Date.now();
      const shift24Start = new Date(now + 23 * 3600_000).toISOString();
      const shift24End = new Date(now + 25 * 3600_000).toISOString();
      const shift2Start = new Date(now + 90 * 60_000).toISOString();
      const shift2End = new Date(now + 150 * 60_000).toISOString();

      const { data: createdShifts, error: shiftErr } = await admin
        .from("shifts")
        .insert([
          {
            event_id: eventId,
            org_id: orgId,
            starts_at: shift24Start,
            ends_at: shift24End,
            capacity: null,
            status: "active",
          },
          {
            event_id: eventId,
            org_id: orgId,
            starts_at: shift2Start,
            ends_at: shift2End,
            capacity: null,
            status: "active",
          },
        ])
        .select("id, starts_at");
      expect(shiftErr).toBeNull();

      const shift24Id = createdShifts!.find((s) => Date.parse(s.starts_at) === Date.parse(shift24Start))!.id;
      const shift2Id = createdShifts!.find((s) => Date.parse(s.starts_at) === Date.parse(shift2Start))!.id;

      // Insert 104 eligible people on the 24h shift + 1 eligible on 2h shift = 105 due reminders.
      // Plus 1 opted-out person and 1 suppressed person (both must be excluded!).
      const peopleRows: Array<{
        id: string;
        org_id: string;
        first_name: string;
        last_name: string;
        email: string;
        reminders_opt_out: boolean;
        unsubscribe_key_version: number;
        unsubscribe_token_hash: string;
      }> = [];
      const rsvpRows: Array<{
        org_id: string;
        event_id: string;
        shift_id: string;
        person_id: string;
        status: string;
      }> = [];

      const firstPersonId = randomUUID();
      for (let i = 0; i < 105; i += 1) {
        const pid = i === 0 ? firstPersonId : randomUUID();
        const unsub = deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: 1,
          rowId: pid,
          secrets,
        });
        peopleRows.push({
          id: pid,
          org_id: orgId,
          first_name: `Vol${i}`,
          last_name: "Tester",
          email: `vol-${i}-${randomUUID().slice(0, 6)}@example.com`,
          reminders_opt_out: false,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: unsub.tokenHash,
        });
        rsvpRows.push({
          org_id: orgId,
          event_id: eventId,
          shift_id: i < 104 ? shift24Id : shift2Id,
          person_id: pid,
          status: "confirmed",
        });
      }

      // Add opted-out & suppressed attendees on shift24
      const optOutId = randomUUID();
      peopleRows.push({
        id: optOutId,
        org_id: orgId,
        first_name: "Opt",
        last_name: "Out",
        email: `optout-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: true,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: 1,
          rowId: optOutId,
          secrets,
        }).tokenHash,
      });
      rsvpRows.push({
        org_id: orgId,
        event_id: eventId,
        shift_id: shift24Id,
        person_id: optOutId,
        status: "confirmed",
      });

      const suppId = randomUUID();
      peopleRows.push({
        id: suppId,
        org_id: orgId,
        first_name: "Supp",
        last_name: "User",
        email: suppressedEmail,
        reminders_opt_out: false,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: 1,
          rowId: suppId,
          secrets,
        }).tokenHash,
      });
      rsvpRows.push({
        org_id: orgId,
        event_id: eventId,
        shift_id: shift24Id,
        person_id: suppId,
        status: "confirmed",
      });

      const { error: pErr } = await admin.from("people").insert(peopleRows);
      expect(pErr).toBeNull();
      const { error: rErr } = await admin.from("rsvps").insert(rsvpRows);
      expect(rErr).toBeNull();

      // Give firstPerson TWO manage tokens so we verify reminder uses the LATEST token!
      const oldTokenId = randomUUID();
      const latestTokenId = randomUUID();
      await admin.from("event_manage_tokens").insert([
        {
          id: oldTokenId,
          org_id: orgId,
          event_id: eventId,
          person_id: firstPersonId,
          key_version: 1,
          token_hash: deriveVersionedToken({
            purpose: "manage",
            keyVersion: 1,
            rowId: oldTokenId,
            secrets,
          }).tokenHash,
          created_at: new Date(now - 3600_000).toISOString(),
        },
        {
          id: latestTokenId,
          org_id: orgId,
          event_id: eventId,
          person_id: firstPersonId,
          key_version: 1,
          token_hash: deriveVersionedToken({
            purpose: "manage",
            keyVersion: 1,
            rowId: latestTokenId,
            secrets,
          }).tokenHash,
          created_at: new Date(now - 60_000).toISOString(),
        },
      ]);

      const expectedLatestRaw = deriveRawToken({
        purpose: "manage",
        keyVersion: 1,
        rowId: latestTokenId,
        secrets,
      });
      const expectedUnsubRaw = deriveRawToken({
        purpose: "unsubscribe",
        keyVersion: 1,
        rowId: firstPersonId,
        secrets,
      });

      const batchCalls: Array<{
        idempotencyKey: string | null;
        emails: Array<{
          to: string;
          text: string;
          headers?: Record<string, string>;
          attachments?: unknown;
        }>;
      }> = [];

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails/batch") {
          const headers = new Headers(init?.headers);
          const emails = JSON.parse(String(init?.body)) as Array<{
            to: string;
            text: string;
            headers?: Record<string, string>;
            attachments?: unknown;
          }>;
          batchCalls.push({
            idempotencyKey: headers.get("idempotency-key"),
            emails,
          });
          return new Response(
            JSON.stringify({
              data: emails.map((_, i) => ({ id: `re_b_${batchCalls.length}_${i}` })),
            }),
            { status: 200 },
          );
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      // 1. Run cron endpoint with valid Bearer CRON_SECRET.
      const cronRes = await cronPost(
        new NextRequest("http://localhost:3000/api/cron/reminders", {
          method: "POST",
          headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = (await cronRes.json()) as {
        ok: boolean;
        pruned_rate_limits: number;
        reminders: { claimed: number; sent: number; chunks: number };
      };
      expect(cronJson.ok).toBe(true);
      expect(cronJson.pruned_rate_limits).toBeGreaterThanOrEqual(1);
      expect(cronJson.reminders.claimed).toBe(105);
      expect(cronJson.reminders.sent).toBe(105);
      expect(cronJson.reminders.chunks).toBe(2);

      // Verify expired rate_limit key pruned and active key preserved.
      const { data: remainingRates } = await admin
        .from("rate_limits")
        .select("key")
        .in("key", [expiredRateKey, activeRateKey]);
      expect(remainingRates).toEqual([{ key: activeRateKey }]);

      // Verify chunk sizes <= 100 (100 + 5), strictly attachment-free.
      expect(batchCalls.map((c) => c.emails.length)).toEqual([100, 5]);
      for (const call of batchCalls) {
        expect(call.idempotencyKey).toBeTruthy();
        for (const em of call.emails) {
          expect(em.attachments).toBeUndefined();
          expect(em.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
          expect(em.headers?.["List-Unsubscribe"]).toContain("/unsubscribe/");
        }
      }

      // Verify firstPerson received the LATEST manage token and valid unsubscribe token.
      const firstEmail = batchCalls
        .flatMap((c) => c.emails)
        .find((e) => e.to === peopleRows[0]!.email)!;
      expect(firstEmail.text).toContain(`/m/${expectedLatestRaw}`);
      expect(firstEmail.text).toContain(`/unsubscribe/${expectedUnsubRaw}`);
      expect(firstEmail.headers?.["List-Unsubscribe"]).toContain(
        `/unsubscribe/${expectedUnsubRaw}`,
      );

      // Verify notification_log recorded 105 reminders (and ZERO for opted-out / suppressed).
      const { count: logCount } = await admin
        .from("notification_log")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgId)
        .in("kind", ["24h", "2h"]);
      expect(logCount).toBe(105);

      // 2. Verify reclaim of failed/expired reminders, 3-attempt retry, and status = 'unknown'.
      const retryPersonId = randomUUID();
      await admin.from("people").insert({
        id: retryPersonId,
        org_id: orgId,
        first_name: "Retry",
        last_name: "User",
        email: `retry-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: false,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: 1,
          rowId: retryPersonId,
          secrets,
        }).tokenHash,
      });
      const retryRsvpId = (
        await admin
          .from("rsvps")
          .insert({
            org_id: orgId,
            event_id: eventId,
            shift_id: shift2Id,
            person_id: retryPersonId,
            status: "confirmed",
          })
          .select("id")
          .single()
      ).data!.id;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails/batch") {
          throw new Error("timeout");
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      expect((await processDueReminders(10)).failed).toBe(1); // attempt 1
      expect((await processDueReminders(10)).failed).toBe(1); // attempt 2
      expect((await processDueReminders(10)).unknown).toBe(1); // attempt 3 -> unknown
      expect((await processDueReminders(10)).claimed).toBe(0); // stops reclaiming

      const { data: rsFinal } = await admin
        .from("reminder_sends")
        .select("status, attempt_count")
        .eq("rsvp_id", retryRsvpId)
        .single();
      expect(rsFinal).toEqual({ status: "unknown", attempt_count: 3 });

      // 3. Reclaim expired-lease claimed row via SKIP LOCKED.
      const leasePersonId = randomUUID();
      await admin.from("people").insert({
        id: leasePersonId,
        org_id: orgId,
        first_name: "Lease",
        last_name: "User",
        email: `lease-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: false,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: 1,
          rowId: leasePersonId,
          secrets,
        }).tokenHash,
      });
      const leaseRsvpId = (
        await admin
          .from("rsvps")
          .insert({
            org_id: orgId,
            event_id: eventId,
            shift_id: shift2Id,
            person_id: leasePersonId,
            status: "confirmed",
          })
          .select("id")
          .single()
      ).data!.id;

      const [claimA, claimB] = await Promise.all([
        admin.rpc("claim_due_reminders", { p_batch_size: 10 }),
        admin.rpc("claim_due_reminders", { p_batch_size: 10 }),
      ]);
      const allClaimed = [...(claimA.data ?? []), ...(claimB.data ?? [])].filter(
        (r) => r.rsvp_id === leaseRsvpId,
      );
      expect(allClaimed).toHaveLength(1);

      await admin
        .from("reminder_sends")
        .update({ claim_expires_at: new Date(Date.now() - 60_000).toISOString() })
        .eq("id", allClaimed[0]!.id);

      const reclaimed = await admin.rpc("claim_due_reminders", { p_batch_size: 10 });
      const reclaimedMatch = (reclaimed.data ?? []).find((r) => r.rsvp_id === leaseRsvpId);
      expect(reclaimedMatch?.attempt_count).toBe(2);
    } finally {
      await admin.from("email_suppressions").delete().eq("email", suppressedEmail);
      await admin
        .from("rate_limits")
        .delete()
        .in("key", [expiredRateKey, activeRateKey]);
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
