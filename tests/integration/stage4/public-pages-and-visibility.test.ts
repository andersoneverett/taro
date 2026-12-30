import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { resetServerEnvCache } from "@/lib/env";
import {
  loadPublicEventPageData,
  loadPublicOrgPageData,
} from "@/lib/public-pages";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 4 public page visibility, privacy masking, and security headers", () => {
  it("configures Referrer-Policy: no-referrer and Cache-Control: no-store on /m and /unsubscribe", async () => {
    const headerRules = await nextConfig.headers?.();
    const sources = new Map((headerRules ?? []).map((r) => [r.source, r.headers]));

    for (const source of ["/m/:path*", "/unsubscribe/:path*", "/api/manage/:path*"]) {
      const ruleHeaders = sources.get(source) ?? [];
      expect(ruleHeaders).toContainEqual({
        key: "Referrer-Policy",
        value: "no-referrer",
      });
      expect(ruleHeaders).toContainEqual({
        key: "Cache-Control",
        value: "no-store",
      });
    }
  });

  it("enforces public view filtering, address_public masking, join_url omission, unlisted/cancelled visibility, and draft/suspended 404s", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s4pub");
    const suspSlug = slug("s4susp");

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Public Visibility Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    const suspOrgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Suspended Org",
          slug: suspSlug,
          timezone: "America/New_York",
          status: "suspended",
          suspended_at: new Date().toISOString(),
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      const { data: events, error: eventsErr } = await admin
        .from("events")
        .insert([
          {
            org_id: orgId,
            title: "Private Address Hybrid Event",
            event_type: "meeting",
            location_type: "hybrid",
            address_text: "999 Secret House Rd",
            address_public: false,
            visibility: "public",
            status: "published",
          },
          {
            org_id: orgId,
            title: "Unlisted Event",
            event_type: "training",
            location_type: "virtual",
            address_text: null,
            address_public: false,
            visibility: "unlisted",
            status: "published",
          },
          {
            org_id: orgId,
            title: "Cancelled Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            address_public: true,
            visibility: "public",
            status: "cancelled",
          },
          {
            org_id: orgId,
            title: "Draft Event",
            event_type: "other",
            location_type: "virtual",
            address_text: null,
            address_public: false,
            visibility: "public",
            status: "draft",
          },
        ])
        .select("id, title");
      expect(eventsErr).toBeNull();

      const privEventId = events!.find((e) => e.title.startsWith("Private"))!.id;
      const unlistedId = events!.find((e) => e.title.startsWith("Unlisted"))!.id;
      const cancelledId = events!.find((e) => e.title.startsWith("Cancelled"))!.id;
      const draftId = events!.find((e) => e.title.startsWith("Draft"))!.id;

      await admin.from("event_private_details").insert({
        event_id: privEventId,
        org_id: orgId,
        join_url: "https://meet.example.org/super-secret-join",
      });

      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: privEventId,
            starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
            capacity: 5,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const p1 = randomUUID();
      const p2 = randomUUID();
      const p3 = randomUUID();
      await admin.from("people").insert([
        {
          id: p1,
          org_id: orgId,
          first_name: "A",
          last_name: "One",
          email: `a-${randomUUID()}@example.com`,
          unsubscribe_token_hash: deriveVersionedToken({ purpose: "unsubscribe", keyVersion: 1, rowId: p1, secrets: SECRETS }).tokenHash,
        },
        {
          id: p2,
          org_id: orgId,
          first_name: "B",
          last_name: "Two",
          email: `b-${randomUUID()}@example.com`,
          unsubscribe_token_hash: deriveVersionedToken({ purpose: "unsubscribe", keyVersion: 1, rowId: p2, secrets: SECRETS }).tokenHash,
        },
        {
          id: p3,
          org_id: orgId,
          first_name: "C",
          last_name: "Three",
          email: `c-${randomUUID()}@example.com`,
          unsubscribe_token_hash: deriveVersionedToken({ purpose: "unsubscribe", keyVersion: 1, rowId: p3, secrets: SECRETS }).tokenHash,
        },
      ]);

      await admin.from("rsvps").insert([
        { org_id: orgId, event_id: privEventId, shift_id: shiftId, person_id: p1, status: "confirmed" },
        { org_id: orgId, event_id: privEventId, shift_id: shiftId, person_id: p2, status: "attended" },
        { org_id: orgId, event_id: privEventId, shift_id: shiftId, person_id: p3, status: "cancelled" },
      ]);

      // /{orgSlug} reads strictly from public_* views: only the public published event appears
      const orgPage = await loadPublicOrgPageData(orgSlug);
      expect(orgPage).not.toBeNull();
      expect(orgPage!.events.map((e) => e.id)).toEqual([privEventId]);
      expect(orgPage!.events[0]!.address_text).toBeNull();
      expect(orgPage!.events[0]!.shifts[0]!.taken_spots).toBe(2);

      // Suspended org returns null (404)
      expect(await loadPublicOrgPageData(suspSlug)).toBeNull();
      expect(await loadPublicEventPageData(suspSlug, privEventId)).toBeNull();

      // Private address event masks address_text and NEVER returns join_url
      const privEventPage = await loadPublicEventPageData(orgSlug, privEventId);
      expect(privEventPage).not.toBeNull();
      expect(privEventPage!.event.address_text).toBeNull();
      expect(JSON.stringify(privEventPage)).not.toContain("999 Secret House Rd");
      expect(JSON.stringify(privEventPage)).not.toContain("super-secret-join");
      expect(privEventPage!.shifts[0]!.taken_spots).toBe(2);

      // Unlisted & cancelled events render; draft returns null (404)
      const unlistedPage = await loadPublicEventPageData(orgSlug, unlistedId);
      expect(unlistedPage?.event.visibility).toBe("unlisted");

      const cancelledPage = await loadPublicEventPageData(orgSlug, cancelledId);
      expect(cancelledPage?.event.status).toBe("cancelled");

      expect(await loadPublicEventPageData(orgSlug, draftId)).toBeNull();
    } finally {
      await admin.from("orgs").delete().in("id", [orgId, suspOrgId]);
    }
  });
});
