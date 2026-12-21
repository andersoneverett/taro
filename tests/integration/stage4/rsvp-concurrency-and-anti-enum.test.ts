import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getLocalSupabaseEnv } from "../../db/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function makeRsvpReq(orgSlug: string, eventId: string, ip: string, body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
    },
  );
}

describe("Stage 4 RSVP concurrency, strict anti-enumeration, atomic rollback, re-RSVP, and rate limits", () => {
  const realFetch = globalThis.fetch;

  beforeAll(() => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const ok = !bodyText.includes("response=bad-turnstile");
        return new Response(JSON.stringify({ success: ok }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("never overbooks, enforces identical 409 shift_full anti-enumeration, rolls back atomically, preserves PII, allows re-RSVP after cancel, and enforces rate limits + RPC lockdown", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s4rsvp");
    const orgId = (
      await admin
        .from("orgs")
        .insert({ name: "RSVP Concurrency Org", slug: orgSlug, timezone: "America/New_York", status: "active" })
        .select("id")
        .single()
    ).data!.id;

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Canvass Capacity Test",
            event_type: "canvass",
            location_type: "hybrid",
            address_text: "777 Private Way",
            address_public: false,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("event_private_details").insert({
        event_id: eventId,
        org_id: orgId,
        join_url: "https://meet.example.org/post-rsvp-room",
      });

      const nowMs = Date.now();
      const { data: shifts } = await admin
        .from("shifts")
        .insert([
          {
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(nowMs + 24 * 3600_000).toISOString(),
            ends_at: new Date(nowMs + 26 * 3600_000).toISOString(),
            capacity: 1,
            status: "active",
          },
          {
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(nowMs + 48 * 3600_000).toISOString(),
            ends_at: new Date(nowMs + 50 * 3600_000).toISOString(),
            capacity: 5,
            status: "active",
          },
        ])
        .select("id, capacity");

      const fullShiftId = shifts!.find((s) => s.capacity === 1)!.id;
      const openShiftId = shifts!.find((s) => s.capacity === 5)!.id;

      // 1. Turnstile failure rejected
      const badTurnstile = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.1", {
          first_name: "Bot",
          last_name: "Test",
          email: `bot-${randomUUID()}@example.com`,
          shift_ids: [openShiftId],
          turnstile_token: "bad-turnstile",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(badTurnstile.status).toBe(400);
      expect(((await badTurnstile.json()) as { code?: string }).code).toBe("turnstile_failed");

      // 2. Concurrent race against capacity = 1: exactly 1 succeeds, 4 get 409 shift_full
      const raceEmails = Array.from({ length: 5 }, (_, i) => `race-${i}-${randomUUID()}@example.com`);
      const raceResponses = await Promise.all(
        raceEmails.map((email, i) =>
          rsvpPost(
            makeRsvpReq(orgSlug, eventId, `198.51.100.${10 + i}`, {
              first_name: `Racer${i}`,
              last_name: "One",
              email,
              phone: "+12025550101",
              shift_ids: [fullShiftId],
              turnstile_token: "valid",
            }),
            { params: Promise.resolve({ orgSlug, eventId }) },
          ),
        ),
      );
      const statuses = raceResponses.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409]);

      const winnerIdx = raceResponses.findIndex((r) => r.status === 201);
      const winnerEmail = raceEmails[winnerIdx]!;
      const winnerBody = (await raceResponses[winnerIdx]!.json()) as {
        managePath: string;
        location: { address_text: string; join_url: string };
      };
      expect(winnerBody.managePath).toMatch(/^\/m\//);
      expect(winnerBody.location.address_text).toBe("777 Private Way");
      expect(winnerBody.location.join_url).toBe("https://meet.example.org/post-rsvp-room");

      // Mark winner attended & opted out of reminders -> capacity=1 stays full!
      const { data: winnerPerson } = await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", winnerEmail)
        .single();
      await admin
        .from("people")
        .update({ reminders_opt_out: true })
        .eq("id", winnerPerson!.id);
      await admin
        .from("rsvps")
        .update({ status: "attended" })
        .eq("shift_id", fullShiftId)
        .eq("person_id", winnerPerson!.id);

      // 3. Adjustment #1: STRICT anti-enumeration on full shift
      //    BOTH existing attendee AND brand-new email get IDENTICAL 409 { error: "Shift full", code: "shift_full" },
      //    while existing attendee still commits confirm_resend in email_outbox!
      const newEmail = `newfull-${randomUUID()}@example.com`;
      const existingFullRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.50", {
          first_name: "OverwriteAttempt",
          last_name: "Name",
          email: winnerEmail,
          phone: "+12025550999",
          shift_ids: [fullShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      const newFullRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.51", {
          first_name: "Brand",
          last_name: "New",
          email: newEmail,
          shift_ids: [fullShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );

      expect(existingFullRes.status).toBe(409);
      expect(newFullRes.status).toBe(409);
      expect(await existingFullRes.json()).toEqual(await newFullRes.json());

      // New email made ZERO mutations in people
      const { data: shouldBeNull } = await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", newEmail)
        .maybeSingle();
      expect(shouldBeNull).toBeNull();

      // Existing attendee got a confirm_resend outbox row
      const { count: resendCount } = await admin
        .from("email_outbox")
        .select("id", { count: "exact", head: true })
        .eq("person_id", winnerPerson!.id)
        .eq("kind", "confirm_resend");
      expect(resendCount).toBe(1);

      // 4. All-or-nothing multi-shift RSVP [openShift, fullShift] leaves ZERO partial mutations
      const atomicEmail = `atomic-${randomUUID()}@example.com`;
      const atomicRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.52", {
          first_name: "Atomic",
          last_name: "Check",
          email: atomicEmail,
          shift_ids: [openShiftId, fullShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(atomicRes.status).toBe(409);
      const { data: atomicPerson } = await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", atomicEmail)
        .maybeSingle();
      expect(atomicPerson).toBeNull();

      // 5. Duplicate RSVP on open shift preserves first_name, last_name, non-null phone, reminders_opt_out
      const dupOpenRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.53", {
          first_name: "Hacked",
          last_name: "Name",
          email: winnerEmail,
          phone: "+12025550999",
          shift_ids: [openShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(dupOpenRes.status).toBe(201);
      const { data: afterDup } = await admin
        .from("people")
        .select("first_name, last_name, phone, reminders_opt_out")
        .eq("id", winnerPerson!.id)
        .single();
      expect(afterDup!.first_name).toBe(`Racer${winnerIdx}`);
      expect(afterDup!.last_name).toBe("One");
      expect(afterDup!.phone).toBe("+12025550101");
      expect(afterDup!.reminders_opt_out).toBe(true);

      // 6. Adjustment #2: Re-RSVP after cancellation succeeds cleanly
      const reRsvpEmail = `rersvp-${randomUUID()}@example.com`;
      const initial = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.60", {
          first_name: "Re",
          last_name: "Join",
          email: reRsvpEmail,
          shift_ids: [openShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(initial.status).toBe(201);
      const { data: rePerson } = await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", reRsvpEmail)
        .single();
      await admin
        .from("rsvps")
        .update({ status: "cancelled" })
        .eq("person_id", rePerson!.id)
        .eq("shift_id", openShiftId);

      const second = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.61", {
          first_name: "Re",
          last_name: "Join",
          email: reRsvpEmail,
          shift_ids: [openShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(second.status).toBe(201);
      const { count: activeAfterRe } = await admin
        .from("rsvps")
        .select("id", { count: "exact", head: true })
        .eq("person_id", rePerson!.id)
        .eq("shift_id", openShiftId)
        .eq("status", "confirmed");
      expect(activeAfterRe).toBe(1);

      // 7. Rate limit: 5/15min per (org, email) -> 6th returns 429
      const limitedEmail = `rl-${randomUUID()}@example.com`;
      for (let i = 0; i < 5; i++) {
        const res = await rsvpPost(
          makeRsvpReq(orgSlug, eventId, `198.51.100.${70 + i}`, {
            first_name: "RL",
            last_name: "Test",
            email: limitedEmail,
            shift_ids: [openShiftId],
            turnstile_token: "valid",
          }),
          { params: Promise.resolve({ orgSlug, eventId }) },
        );
        expect(res.status).toBe(201);
      }
      const blockedEmailRes = await rsvpPost(
        makeRsvpReq(orgSlug, eventId, "198.51.100.79", {
          first_name: "RL",
          last_name: "Test",
          email: limitedEmail,
          shift_ids: [openShiftId],
          turnstile_token: "valid",
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(blockedEmailRes.status).toBe(429);

      // 8. Anon cannot invoke any Stage 4 SECURITY DEFINER RPC directly
      const env = getLocalSupabaseEnv();
      for (const rpc of [
        "check_and_increment_rate_limit",
        "create_or_update_rsvp",
        "cancel_rsvp",
        "change_rsvp_shifts",
      ]) {
        const resp = await realFetch(`${env.apiUrl}/rest/v1/rpc/${rpc}`, {
          method: "POST",
          headers: {
            apikey: env.anonKey,
            Authorization: `Bearer ${env.anonKey}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        });
        expect(resp.status, `anon must be blocked from RPC ${rpc}`).toBeGreaterThanOrEqual(400);
      }
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
