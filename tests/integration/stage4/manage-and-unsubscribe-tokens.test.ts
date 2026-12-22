import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DELETE as manageDelete,
  GET as manageGet,
  PATCH as managePatch,
} from "@/app/api/manage/[token]/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import {
  GET as unsubGet,
  POST as unsubPost,
} from "@/app/unsubscribe/[token]/route";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 4 manage links, key rotation/revocation, dynamic expiry, and RFC 8058 unsubscribe", () => {
  const realFetch = globalThis.fetch;

  beforeAll(() => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.TOKEN_SECRET_MIN_VERSION;
    resetServerEnvCache();
  });

  it("preserves prior /m links, supports shift change/cancel, key revocation, dynamic expiry extension, and GET vs cross-origin RFC 8058 POST unsubscribe", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s4tok");
    const orgId = (
      await admin
        .from("orgs")
        .insert({ name: "Token Test Org", slug: orgSlug, timezone: "America/New_York", status: "active" })
        .select("id")
        .single()
    ).data!.id;

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Token Lifecycle Event",
            event_type: "meeting",
            location_type: "hybrid",
            address_text: "42 Private Blvd",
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
        join_url: "https://meet.example.org/token-room",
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
            capacity: 5,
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
        .select("id, starts_at")
        .order("starts_at", { ascending: true });

      const shift1Id = shifts![0]!.id;
      const shift2Id = shifts![1]!.id;
      const email = `tokvol-${randomUUID()}@example.com`;

      // RSVP #1 -> token1
      const r1 = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.1" },
          body: JSON.stringify({
            first_name: "Sam",
            last_name: "Token",
            email,
            shift_ids: [shift1Id],
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(r1.status).toBe(201);
      const r1Body = (await r1.json()) as Record<string, unknown>;
      expect(r1Body).not.toHaveProperty("managePath");

      // Derive token1 from the DB manage token row (matching what the confirmation email delivers)
      const { data: token1Row } = await admin
        .from("event_manage_tokens")
        .select("id, key_version")
        .eq("org_id", orgId)
        .eq("event_id", eventId)
        .order("created_at", { ascending: true })
        .limit(1)
        .single();
      const token1 = deriveVersionedToken({
        purpose: "manage",
        keyVersion: token1Row!.key_version,
        rowId: token1Row!.id,
        secrets: getServerEnv().tokenSecrets,
      }).rawToken;

      // RSVP #2 -> token2; earlier token1 MUST keep working!
      const r2 = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.2" },
          body: JSON.stringify({
            first_name: "Sam",
            last_name: "Token",
            email,
            shift_ids: [shift1Id],
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(r2.status).toBe(201);

      const getRes = await manageGet(
        new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
          headers: { "x-forwarded-for": "203.0.113.3" },
        }),
        { params: Promise.resolve({ token: token1 }) },
      );
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(getRes.headers.get("Cache-Control")).toBe("no-store");
      const manageData = (await getRes.json()) as {
        event: { address_text: string; join_url: string };
        person: { id: string };
      };
      expect(manageData.event.address_text).toBe("42 Private Blvd");
      expect(manageData.event.join_url).toBe("https://meet.example.org/token-room");

      // Change shifts from shift1 -> shift2
      const patchRes = await managePatch(
        new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.4" },
          body: JSON.stringify({ target_shift_ids: [shift2Id] }),
        }),
        { params: Promise.resolve({ token: token1 }) },
      );
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as { active_shift_ids: string[] }).active_shift_ids).toEqual([
        shift2Id,
      ]);

      // Cancel shift2 via DELETE /api/manage/{token}
      const delRes = await manageDelete(
        new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
          method: "DELETE",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.5" },
          body: JSON.stringify({ shift_id: shift2Id }),
        }),
        { params: Promise.resolve({ token: token1 }) },
      );
      expect(delRes.status).toBe(200);

      // Dynamic expiry: move all shifts > 72h into the past -> expired (410)
      await admin
        .from("shifts")
        .update({
          starts_at: new Date(nowMs - 100 * 3600_000).toISOString(),
          ends_at: new Date(nowMs - 96 * 3600_000).toISOString(),
        })
        .eq("event_id", eventId);

      const expiredRes = await manageGet(
        new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
          headers: { "x-forwarded-for": "203.0.113.6" },
        }),
        { params: Promise.resolve({ token: token1 }) },
      );
      expect(expiredRes.status).toBe(410);

      // Extend shift via update_shift_times -> SAME manage link reactivates dynamically!
      await admin.rpc("update_shift_times", {
        p_org_id: orgId,
        p_shift_id: shift2Id,
        p_starts_at: new Date(nowMs + 24 * 3600_000).toISOString(),
        p_ends_at: new Date(nowMs + 26 * 3600_000).toISOString(),
      });
      const reactivatedRes = await manageGet(
        new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
          headers: { "x-forwarded-for": "203.0.113.7" },
        }),
        { params: Promise.resolve({ token: token1 }) },
      );
      expect(reactivatedRes.status).toBe(200);

      // Key-version revocation: bump MIN_VERSION above token key_version (1 -> 2) -> rejected (410)
      const env = getServerEnv();
      const origSecrets = process.env.TOKEN_SECRETS_JSON;
      const origCur = process.env.TOKEN_SECRET_CURRENT_VERSION;
      const origMin = process.env.TOKEN_SECRET_MIN_VERSION;
      process.env.TOKEN_SECRETS_JSON = JSON.stringify({
        "1": env.tokenSecrets["1"],
        "2": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
      });
      process.env.TOKEN_SECRET_CURRENT_VERSION = "2";
      process.env.TOKEN_SECRET_MIN_VERSION = "2";
      resetServerEnvCache();

      try {
        const revokedRes = await manageGet(
          new NextRequest(`http://localhost:3000/api/manage/${token1}`, {
            headers: { "x-forwarded-for": "203.0.113.8" },
          }),
          { params: Promise.resolve({ token: token1 }) },
        );
        expect(revokedRes.status).toBe(410);
      } finally {
        process.env.TOKEN_SECRETS_JSON = origSecrets;
        process.env.TOKEN_SECRET_CURRENT_VERSION = origCur;
        process.env.TOKEN_SECRET_MIN_VERSION = origMin;
        resetServerEnvCache();
      }

      // Adjustment #3: GET /unsubscribe/{token} changes NOTHING, zero scripts, no raw token in HTML
      const personId = manageData.person.id;
      const unsubToken = deriveVersionedToken({
        purpose: "unsubscribe",
        keyVersion: 1,
        rowId: personId,
        secrets: env.tokenSecrets,
      }).rawToken;

      const unsubGetRes = await unsubGet(
        new NextRequest(`http://localhost:3000/unsubscribe/${unsubToken}`),
        { params: Promise.resolve({ token: unsubToken }) },
      );
      expect(unsubGetRes.status).toBe(200);
      expect(unsubGetRes.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(unsubGetRes.headers.get("Cache-Control")).toBe("no-store");
      const unsubHtml = await unsubGetRes.text();
      expect(unsubHtml).not.toContain("<script");
      expect(unsubHtml).not.toContain(unsubToken);
      expect(unsubHtml).toContain('<form method="POST">');

      const { data: beforePost } = await admin
        .from("people")
        .select("reminders_opt_out")
        .eq("id", personId)
        .single();
      expect(beforePost!.reminders_opt_out).toBe(false);

      // RFC 8058 cross-origin one-click POST succeeds WITHOUT rejecting Origin
      const unsubPostRes = await unsubPost(
        new NextRequest(`http://localhost:3000/unsubscribe/${unsubToken}`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://mail.google.com",
          },
          body: "List-Unsubscribe=One-Click",
        }),
        { params: Promise.resolve({ token: unsubToken }) },
      );
      expect(unsubPostRes.status).toBe(200);

      const { data: afterPost } = await admin
        .from("people")
        .select("reminders_opt_out")
        .eq("id", personId)
        .single();
      expect(afterPost!.reminders_opt_out).toBe(true);
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
