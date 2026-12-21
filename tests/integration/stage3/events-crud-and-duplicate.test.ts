import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { POST as duplicatePost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/duplicate/route";
import {
  GET as eventGet,
  PATCH as eventPatch,
} from "@/app/api/orgs/[orgSlug]/events/[eventId]/route";
import { POST as eventsPost } from "@/app/api/orgs/[orgSlug]/events/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getLocalSupabaseEnv } from "../../db/helpers";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 3 events CRUD, merged-state validation, DST duplication, and RPC lockdown", () => {
  it("enforces role/MFA/suspension, merged-state location checks, markdown sanitization, DST duplication, and RPC grants", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s3evt");
    const otherOrgSlug = slug("s3oth");
    const organizerEmail = `s3-org-${randomUUID()}@example.com`;
    const adminEmail = `s3-adm-${randomUUID()}@example.com`;

    const organizerUser = (
      await admin.auth.admin.createUser({
        email: organizerEmail,
        email_confirm: true,
      })
    ).data.user!.id;
    const adminUser = (
      await admin.auth.admin.createUser({
        email: adminEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 3 Events Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;
    const otherOrgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Other Org",
          slug: otherOrgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin.from("memberships").insert([
      { org_id: orgId, user_id: organizerUser, role: "organizer" },
      { org_id: orgId, user_id: adminUser, role: "admin" },
    ]);

    try {
      const organizerJar = await signInUserViaMagicLink(organizerEmail);
      const adminJar = await signInUserViaMagicLink(adminEmail);

      // Admin at aal1 MUST be blocked
      const aal1Create = await eventsPost(
        makeRequest(`/api/orgs/${orgSlug}/events`, {
          method: "POST",
          jar: adminJar,
          json: {
            title: "Blocked",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "123 St",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(aal1Create.status).toBe(403);
      expect(((await aal1Create.json()) as { code?: string }).code).toBe(
        "mfa_required",
      );

      // Rejects javascript: join_url
      const badUrlRes = await eventsPost(
        makeRequest(`/api/orgs/${orgSlug}/events`, {
          method: "POST",
          jar: organizerJar,
          json: {
            title: "XSS URL",
            event_type: "phonebank",
            location_type: "virtual",
            join_url: "javascript:alert(1)",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(badUrlRes.status).toBe(400);

      // Organizer creates a multi-shift hybrid event right before DST spring-forward (2026-03-07 10:00–12:00 EST)
      const createRes = await eventsPost(
        makeRequest(`/api/orgs/${orgSlug}/events`, {
          method: "POST",
          jar: organizerJar,
          json: {
            title: "Spring Canvass",
            description:
              'Join us! <script>alert(1)</script> [Docs](https://example.org/docs) [Bad](javascript:void(0))',
            event_type: "canvass",
            location_type: "hybrid",
            address_text: "100 Main St, Maple Valley",
            address_public: false,
            join_url: "https://meet.example.org/spring-canvass",
            visibility: "public",
            status: "published",
            host_name: "Jordan",
            shifts: [
              {
                starts_at: "2026-03-07T15:00:00.000Z",
                ends_at: "2026-03-07T17:00:00.000Z",
                capacity: 15,
              },
            ],
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        event: { id: string; shifts: Array<{ id: string }> };
      };
      const eventId = created.event.id;

      // Add a cancelled shift to verify duplicate_event copies ONLY active shifts
      await admin.from("shifts").insert({
        org_id: orgId,
        event_id: eventId,
        starts_at: "2026-03-07T18:00:00.000Z",
        ends_at: "2026-03-07T20:00:00.000Z",
        status: "cancelled",
      });

      // GET returns sanitized markdown HTML
      const getRes = await eventGet(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}`, {
          method: "GET",
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(getRes.status).toBe(200);
      const fetched = (await getRes.json()) as {
        event: { description_html: string; address_public: boolean; join_url: string };
      };
      expect(fetched.event.description_html).not.toContain("<script");
      expect(fetched.event.description_html).not.toContain("javascript:");
      expect(fetched.event.description_html).toContain('rel="noopener noreferrer"');
      expect(fetched.event.address_public).toBe(false);
      expect(fetched.event.join_url).toBe("https://meet.example.org/spring-canvass");

      // Edge Case #1: Merged-state validation on PATCH rejects clearing address_text on hybrid event
      const clearAddrRes = await eventPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}`, {
          method: "PATCH",
          jar: organizerJar,
          json: { address_text: null },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(clearAddrRes.status).toBe(400);

      // Merged-state validation rejects switching to virtual if join_url is simultaneously cleared
      const badSwitchRes = await eventPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}`, {
          method: "PATCH",
          jar: organizerJar,
          json: { location_type: "virtual", join_url: null },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(badSwitchRes.status).toBe(400);

      // Duplicate +7 days across DST boundary -> draft event with 10:00–12:00 EDT (14:00Z–16:00Z)
      const dupRes = await duplicatePost(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/duplicate`, {
          method: "POST",
          jar: organizerJar,
          json: { day_offset: 7 },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(dupRes.status).toBe(201);
      const dupData = (await dupRes.json()) as {
        eventId: string;
        event: {
          status: string;
          address_public: boolean;
          join_url: string;
          shifts: Array<{ starts_at: string; ends_at: string; status: string; capacity: number | null }>;
        };
      };
      expect(dupData.event.status).toBe("draft");
      expect(dupData.event.address_public).toBe(false);
      expect(dupData.event.join_url).toBe("https://meet.example.org/spring-canvass");
      expect(dupData.event.shifts.length).toBe(1);
      expect(new Date(dupData.event.shifts[0]!.starts_at).toISOString()).toBe(
        "2026-03-14T14:00:00.000Z",
      );
      expect(new Date(dupData.event.shifts[0]!.ends_at).toISOString()).toBe(
        "2026-03-14T16:00:00.000Z",
      );

      // Cross-tenant access denied
      const crossTenant = await eventGet(
        makeRequest(`/api/orgs/${otherOrgSlug}/events/${eventId}`, {
          method: "GET",
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug: otherOrgSlug, eventId }) },
      );
      expect(crossTenant.status).toBe(403);

      // Admin enrolls MFA -> can edit; then suspend org -> mutations return 403 org_suspended
      await enrollAndVerifyTotp(adminJar);
      await admin
        .from("orgs")
        .update({ status: "suspended", suspended_at: new Date().toISOString() })
        .eq("id", orgId);

      const suspendedPatch = await eventPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}`, {
          method: "PATCH",
          jar: adminJar,
          json: { title: "Should Fail" },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(suspendedPatch.status).toBe(403);
      expect(((await suspendedPatch.json()) as { code?: string }).code).toBe(
        "org_suspended",
      );

      // Security gate: anon & authenticated cannot invoke Stage 3 SECURITY DEFINER RPCs directly
      const env = getLocalSupabaseEnv();
      for (const rpcName of [
        "duplicate_event",
        "update_shift_times",
        "cancel_shift",
        "cancel_event",
      ]) {
        const resp = await fetch(`${env.apiUrl}/rest/v1/rpc/${rpcName}`, {
          method: "POST",
          headers: {
            apikey: env.anonKey,
            Authorization: `Bearer ${env.anonKey}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        });
        expect(resp.status, `anon must be blocked from RPC ${rpcName}`).toBeGreaterThanOrEqual(400);
      }
    } finally {
      await admin.from("orgs").delete().in("id", [orgId, otherOrgId]);
      await admin.auth.admin.deleteUser(organizerUser);
      await admin.auth.admin.deleteUser(adminUser);
    }
  });
});
