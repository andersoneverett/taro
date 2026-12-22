import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { drainOutboxBatch, drainSingleOutboxRow } from "@/lib/email/outbox";
import { resetServerEnvCache } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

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

function makeRsvpReq(orgSlug: string, eventId: string, ip: string, body: unknown) {
  return new NextRequest(
    `http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
    },
  );
}

describe("Stage 5 outbox delivery, .ics attachments, retries, suppression & RPC security", () => {
  it("blocks anon from invoking Stage 5 service_role-only RPCs", async () => {
    const anon = createSupabaseEphemeralAnonClient();
    const { error: e1 } = await anon.rpc("prune_expired_rate_limits");
    const { error: e2 } = await anon.rpc("claim_outbox_batch", { p_batch_size: 5 });
    const { error: e3 } = await anon.rpc("claim_outbox_row", { p_outbox_id: randomUUID() });
    const { error: e4 } = await anon.rpc("claim_due_reminders", { p_batch_size: 5 });

    expect(e1).not.toBeNull();
    expect(e2).not.toBeNull();
    expect(e3).not.toBeNull();
    expect(e4).not.toBeNull();
  });

  it("handles immediate outbox failure recovery with stable Idempotency-Key, .ics attachment, opt-out vs suppression, and no timing oracle on shift_full", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s5out");
    const createdSuppressedEmails: string[] = [];

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 5 Outbox Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("org_private_settings").insert({
        org_id: orgId,
        contact_email: "contact@example.com",
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Canvass Launch",
            event_type: "canvass",
            location_type: "hybrid",
            address_text: "100 Civic Center Way",
            address_public: true,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("event_private_details").insert({
        event_id: eventId,
        org_id: orgId,
        join_url: "https://meet.example.com/canvass",
      });

      const startsAt = new Date(Date.now() + 48 * 3600_000).toISOString();
      const endsAt = new Date(Date.now() + 50 * 3600_000).toISOString();
      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            event_id: eventId,
            org_id: orgId,
            starts_at: startsAt,
            ends_at: endsAt,
            capacity: 1,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      // Capture Resend calls: first attempt fails with 500, second succeeds.
      const resendCalls: Array<{
        idempotencyKey: string | null;
        body: {
          to: string;
          attachments?: Array<{ filename: string; content: string }>;
        };
      }> = [];
      let failNextResend = true;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url === "https://api.resend.com/emails") {
          const headers = new Headers(init?.headers);
          const body = JSON.parse(String(init?.body)) as {
            to: string;
            attachments?: Array<{ filename: string; content: string }>;
          };
          resendCalls.push({
            idempotencyKey: headers.get("idempotency-key"),
            body,
          });
          if (failNextResend) {
            return new Response(JSON.stringify({ message: "Resend down" }), { status: 500 });
          }
          return new Response(JSON.stringify({ id: `re_msg_${resendCalls.length}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      // 1. RSVP commits cleanly even though immediate Resend call returns 500.
      const attendeeEmail = `s5-attendee-${randomUUID()}@example.com`;
      const rsvpRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "203.0.113.10", {
          first_name: "Casey",
          last_name: "Tester",
          email: attendeeEmail,
          shift_ids: [shiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(rsvpRes.status).toBe(201);
      expect(resendCalls).toHaveLength(1);

      const { data: firstOutbox } = await admin
        .from("email_outbox")
        .select("id, status, attempt_count")
        .eq("event_id", eventId)
        .eq("kind", "confirm")
        .single();
      expect(firstOutbox!.status).toBe("failed");
      expect(firstOutbox!.attempt_count).toBe(1);
      const firstIdempotencyKey = resendCalls[0]!.idempotencyKey;
      expect(firstIdempotencyKey).toBe(`outbox-${firstOutbox!.id}`);

      // 2. Retry via drainSingleOutboxRow uses SAME Idempotency-Key & delivers .ics + notification_log.
      failNextResend = false;
      const retrySummary = await drainSingleOutboxRow(firstOutbox!.id);
      expect(retrySummary.sent).toBe(1);
      expect(resendCalls).toHaveLength(2);
      expect(resendCalls[1]!.idempotencyKey).toBe(firstIdempotencyKey);
      expect(resendCalls[1]!.body.attachments).toHaveLength(1);

      const decodedIcs = Buffer.from(
        resendCalls[1]!.body.attachments![0]!.content,
        "base64",
      ).toString("utf8");
      expect(decodedIcs).toContain(`UID:${shiftId}@`);
      expect(decodedIcs).toContain("METHOD:REQUEST\r\n");
      expect(decodedIcs).toContain("SEQUENCE:0\r\n");

      const { data: sentRow } = await admin
        .from("email_outbox")
        .select("status, provider_message_id")
        .eq("id", firstOutbox!.id)
        .single();
      expect(sentRow!.status).toBe("sent");
      expect(sentRow!.provider_message_id).toBe("re_msg_2");

      // 3. User Detail #3: shift_full for existing attendee MUST NOT call Resend synchronously!
      const callsBeforeFull = resendCalls.length;
      const fullRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "203.0.113.11", {
          first_name: "Casey",
          last_name: "Tester",
          email: attendeeEmail,
          shift_ids: [shiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(fullRes.status).toBe(409);
      expect(resendCalls.length).toBe(callsBeforeFull);

      // 4. Transactional mail ignores reminders_opt_out = true!
      const { data: person } = await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", attendeeEmail)
        .single();
      await admin
        .from("people")
        .update({ reminders_opt_out: true })
        .eq("id", person!.id);

      const { data: resendOutbox } = await admin
        .from("email_outbox")
        .select("id")
        .eq("person_id", person!.id)
        .eq("kind", "confirm_resend")
        .single();

      const optOutDrain = await drainSingleOutboxRow(resendOutbox!.id);
      expect(optOutDrain.sent).toBe(1);

      // 5. User Detail #2: Suppressed recipient is terminally skipped (failed/3/'suppressed'),
      //    NEVER calls Resend, and does NOT write notification_log!
      const suppressedEmail = `s5-suppressed-${randomUUID()}@example.com`.toLowerCase();
      createdSuppressedEmails.push(suppressedEmail);
      await admin.from("email_suppressions").insert({
        email: suppressedEmail,
        reason: "hard_bounce",
      });

      const suppPersonId = randomUUID();
      const secrets = JSON.parse(process.env.TOKEN_SECRETS_JSON!) as Record<string, string>;
      const unsubTok = deriveVersionedToken({
        purpose: "unsubscribe",
        keyVersion: 1,
        rowId: suppPersonId,
        secrets,
      });
      await admin.from("people").insert({
        id: suppPersonId,
        org_id: orgId,
        first_name: "Bounced",
        last_name: "User",
        email: suppressedEmail,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubTok.tokenHash,
      });

      const suppOutboxId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: suppPersonId,
            event_id: eventId,
            kind: "confirm",
            payload: {
              ics_method: "REQUEST",
              manage_token_id: null,
              shift_ids: [shiftId],
              rsvp_ids: [],
              shifts: [{ shift_id: shiftId, sequence: 0, starts_at: startsAt, ends_at: endsAt }],
            },
          })
          .select("id")
          .single()
      ).data!.id;

      const callsBeforeSupp = resendCalls.length;
      const suppDrain = await drainSingleOutboxRow(suppOutboxId);
      expect(suppDrain.suppressed).toBe(1);
      expect(resendCalls.length).toBe(callsBeforeSupp);

      const { data: suppOutboxAfter } = await admin
        .from("email_outbox")
        .select("status, attempt_count, last_error, claim_expires_at")
        .eq("id", suppOutboxId)
        .single();
      expect(suppOutboxAfter).toEqual({
        status: "failed",
        attempt_count: 3,
        last_error: "suppressed",
        claim_expires_at: null,
      });

      const { count: suppLogCount } = await admin
        .from("notification_log")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgId)
        .is("rsvp_id", null);
      expect(suppLogCount).toBe(0);

      // 6. Three indeterminate timeouts mark status = 'unknown' and stop reclaiming.
      const unknownOutboxId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: person!.id,
            event_id: eventId,
            kind: "confirm_resend",
            payload: {
              ics_method: "REQUEST",
              manage_token_id: null,
              shift_ids: [shiftId],
              rsvp_ids: [],
              shifts: [{ shift_id: shiftId, sequence: 0, starts_at: startsAt, ends_at: endsAt }],
            },
          })
          .select("id")
          .single()
      ).data!.id;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url === "https://api.resend.com/emails") {
          throw new Error("socket hang up timeout");
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      expect((await drainSingleOutboxRow(unknownOutboxId)).failed).toBe(1);
      expect((await drainSingleOutboxRow(unknownOutboxId)).failed).toBe(1);
      expect((await drainSingleOutboxRow(unknownOutboxId)).unknown).toBe(1);
      // 4th call claims nothing because attempt_count = 3 and status = 'unknown'.
      expect((await drainSingleOutboxRow(unknownOutboxId)).claimed).toBe(0);

      const { data: unknownRow } = await admin
        .from("email_outbox")
        .select("status, attempt_count")
        .eq("id", unknownOutboxId)
        .single();
      expect(unknownRow).toEqual({ status: "unknown", attempt_count: 3 });

      // 7. Concurrent claim_outbox_batch honors SKIP LOCKED + expired-lease reclaim.
      const lockOutboxId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: person!.id,
            event_id: eventId,
            kind: "confirm_resend",
            payload: {
              ics_method: "REQUEST",
              manage_token_id: null,
              shift_ids: [shiftId],
              rsvp_ids: [],
              shifts: [{ shift_id: shiftId, sequence: 0, starts_at: startsAt, ends_at: endsAt }],
            },
          })
          .select("id")
          .single()
      ).data!.id;

      const [c1, c2] = await Promise.all([
        admin.rpc("claim_outbox_batch", { p_batch_size: 10 }),
        admin.rpc("claim_outbox_batch", { p_batch_size: 10 }),
      ]);
      const claimedIds1 = (c1.data ?? []).map((r) => r.id);
      const claimedIds2 = (c2.data ?? []).map((r) => r.id);
      const overlap = claimedIds1.filter((id) => claimedIds2.includes(id));
      expect(overlap).toHaveLength(0);
      expect([...claimedIds1, ...claimedIds2]).toContain(lockOutboxId);

      // Reclaiming after lease expires succeeds.
      await admin
        .from("email_outbox")
        .update({ claim_expires_at: new Date(Date.now() - 60_000).toISOString() })
        .eq("id", lockOutboxId);

      const reclaimed = await admin.rpc("claim_outbox_row", { p_outbox_id: lockOutboxId });
      expect(reclaimed.data?.[0]?.attempt_count).toBe(2);

      // Clean up with batch drain check (no unhandled errors).
      await drainOutboxBatch(1);
    } finally {
      if (createdSuppressedEmails.length > 0) {
        await admin
          .from("email_suppressions")
          .delete()
          .in("email", createdSuppressedEmails);
      }
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
