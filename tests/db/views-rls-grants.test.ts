import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createAdminClient,
  createAnonClient,
  createAuthClient,
  getLocalSupabaseEnv,
  makePersonInsert,
  uniqueSlug,
  withPgClient,
} from "./helpers";

const ALL_16_TABLES = [
  "orgs",
  "org_private_settings",
  "platform_admins",
  "memberships",
  "events",
  "event_private_details",
  "shifts",
  "people",
  "email_suppressions",
  "rsvps",
  "event_manage_tokens",
  "email_outbox",
  "reminder_sends",
  "notification_log",
  "rate_limits",
  "audit_log",
] as const;

const DASHBOARD_8_TABLES = [
  "orgs",
  "org_private_settings",
  "events",
  "event_private_details",
  "shifts",
  "people",
  "rsvps",
  "memberships",
] as const;

const SERVER_ONLY_8_TABLES = [
  "platform_admins",
  "event_manage_tokens",
  "email_outbox",
  "reminder_sends",
  "notification_log",
  "email_suppressions",
  "rate_limits",
  "audit_log",
] as const;

describe("Stage 1 public views, RLS matrix, and explicit grants", () => {
  it("configures public_* views with security_invoker=false and security_barrier=true", async () => {
    await withPgClient(async (pg) => {
      const result = await pg.query<{ relname: string; reloptions: string[] | null }>(
        `SELECT c.relname, c.reloptions
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = ANY($1::text[])
         ORDER BY c.relname`,
        [["public_events", "public_orgs", "public_shifts"]],
      );

      expect(result.rows.map((r) => r.relname)).toEqual([
        "public_events",
        "public_orgs",
        "public_shifts",
      ]);
      for (const row of result.rows) {
        expect(row.reloptions).toContain("security_invoker=false");
        expect(row.reloptions).toContain("security_barrier=true");
      }
    });
  });

  it("enforces public view filtering, address_public masking, taken_spots, and full RLS matrix", async () => {
    const admin = createAdminClient();
    const anon = createAnonClient();

    const uOrgAOrganizer = (
      await admin.auth.admin.createUser({
        email: `rls-org-a-org-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uOrgAAdmin = (
      await admin.auth.admin.createUser({
        email: `rls-org-a-adm-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uPlatformAdmin = (
      await admin.auth.admin.createUser({
        email: `rls-plat-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    let orgA = "";
    let orgB = "";
    let orgSuspended = "";

    try {
      // Seed via service_role
      orgA = (
        await admin
          .from("orgs")
          .insert({
            name: "Alpha Campaign",
            slug: uniqueSlug("alpha"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      orgB = (
        await admin
          .from("orgs")
          .insert({
            name: "Beta Campaign",
            slug: uniqueSlug("beta"),
            timezone: "America/Chicago",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      orgSuspended = (
        await admin
          .from("orgs")
          .insert({
            name: "Suspended Campaign",
            slug: uniqueSlug("suspended"),
            timezone: "America/New_York",
            status: "suspended",
            suspended_at: new Date().toISOString(),
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("platform_admins").insert({ user_id: uPlatformAdmin });
      await admin.from("memberships").insert([
        { user_id: uOrgAOrganizer, org_id: orgA, role: "organizer" },
        { user_id: uOrgAAdmin, org_id: orgA, role: "admin" },
      ]);

      await admin.from("org_private_settings").insert([
        { org_id: orgA, contact_email: "alpha-contact@example.com" },
        { org_id: orgB, contact_email: "beta-contact@example.com" },
      ]);

      const pubEvent = (
        await admin
          .from("events")
          .insert({
            org_id: orgA,
            title: "Public Address Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "123 Public Ave",
            address_public: true,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const privAddrEvent = (
        await admin
          .from("events")
          .insert({
            org_id: orgA,
            title: "Private Address Event",
            event_type: "meeting",
            location_type: "hybrid",
            address_text: "999 Secret St",
            address_public: false,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("event_private_details").insert({
        event_id: privAddrEvent,
        org_id: orgA,
        join_url: "https://meet.example.com/secret-room",
      });

      // Draft, unlisted, and cancelled events must NOT appear in public_events
      await admin.from("events").insert([
        {
          org_id: orgA,
          title: "Draft Event",
          event_type: "other",
          location_type: "virtual",
          visibility: "public",
          status: "draft",
        },
        {
          org_id: orgA,
          title: "Unlisted Event",
          event_type: "other",
          location_type: "virtual",
          visibility: "unlisted",
          status: "published",
        },
        {
          org_id: orgA,
          title: "Cancelled Event",
          event_type: "other",
          location_type: "virtual",
          visibility: "public",
          status: "cancelled",
        },
        {
          org_id: orgSuspended,
          title: "Suspended Org Event",
          event_type: "other",
          location_type: "virtual",
          visibility: "public",
          status: "published",
        },
        {
          org_id: orgB,
          title: "Beta Event",
          event_type: "phonebank",
          location_type: "virtual",
          visibility: "public",
          status: "published",
        },
      ]);

      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgA,
            event_id: pubEvent,
            starts_at: new Date(Date.now() + 86400_000).toISOString(),
            ends_at: new Date(Date.now() + 90000_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const people = [
        makePersonInsert(orgA, `p1-${randomUUID()}@example.com`),
        makePersonInsert(orgA, `p2-${randomUUID()}@example.com`),
        makePersonInsert(orgA, `p3-${randomUUID()}@example.com`),
        makePersonInsert(orgA, `p4-${randomUUID()}@example.com`),
      ];
      await admin.from("people").insert(people);

      await admin.from("rsvps").insert([
        { org_id: orgA, event_id: pubEvent, shift_id: shiftId, person_id: people[0]!.id, status: "confirmed" },
        { org_id: orgA, event_id: pubEvent, shift_id: shiftId, person_id: people[1]!.id, status: "attended" },
        { org_id: orgA, event_id: pubEvent, shift_id: shiftId, person_id: people[2]!.id, status: "no_show" },
        { org_id: orgA, event_id: pubEvent, shift_id: shiftId, person_id: people[3]!.id, status: "cancelled" },
      ]);

      // --- 1. ANON checks ---
      const { data: pubOrgs } = await anon
        .from("public_orgs")
        .select("*")
        .in("id", [orgA, orgB, orgSuspended]);
      expect(pubOrgs?.map((o) => o.id).sort()).toEqual([orgA, orgB].sort());
      // Private/internal columns omitted
      expect(Object.keys(pubOrgs![0]!)).not.toContain("is_demo");
      expect(Object.keys(pubOrgs![0]!)).not.toContain("status");
      expect(Object.keys(pubOrgs![0]!)).not.toContain("suspended_at");

      const { data: pubEvents } = await anon
        .from("public_events")
        .select("*")
        .in("org_id", [orgA, orgSuspended]);
      expect(pubEvents?.length).toBe(2);
      const pubAddrRow = pubEvents!.find((e) => e.id === pubEvent)!;
      const privAddrRow = pubEvents!.find((e) => e.id === privAddrEvent)!;
      expect(pubAddrRow.address_text).toBe("123 Public Ave");
      expect(privAddrRow.address_text).toBeNull();
      expect(Object.keys(pubAddrRow)).not.toContain("created_by");
      expect(Object.keys(pubAddrRow)).not.toContain("join_url");

      const { data: pubShift } = await anon
        .from("public_shifts")
        .select("*")
        .eq("id", shiftId)
        .single();
      // confirmed + attended + no_show = 3 (cancelled excluded)
      expect(pubShift?.taken_spots).toBe(3);

      // Anon MUST fail to read ALL 16 base tables
      for (const table of ALL_16_TABLES) {
        const { error } = await anon.from(table).select("*").limit(1);
        expect(error, `anon should be denied SELECT on ${table}`).not.toBeNull();
      }

      // --- 2. ORGANIZER (AAL1) checks ---
      const organizerClient = createAuthClient({
        userId: uOrgAOrganizer,
        aal: "aal1",
      });
      const { data: orgEvents } = await organizerClient.from("events").select("id, org_id");
      expect(orgEvents?.every((e) => e.org_id === orgA)).toBe(true);
      expect((orgEvents?.length ?? 0) > 0).toBe(true);

      // --- 3. ADMIN (AAL1 blocked vs AAL2 own-org) checks ---
      const adminAal1 = createAuthClient({ userId: uOrgAAdmin, aal: "aal1" });
      const { data: adminAal1Orgs } = await adminAal1.from("orgs").select("id");
      expect(adminAal1Orgs).toEqual([]);

      const adminAal2 = createAuthClient({ userId: uOrgAAdmin, aal: "aal2" });
      const { data: adminAal2Orgs } = await adminAal2.from("orgs").select("id");
      expect(adminAal2Orgs?.map((o) => o.id)).toEqual([orgA]);

      // --- 4. PLATFORM_ADMIN (AAL1 blocked vs AAL2 all-org) checks ---
      const platAal1 = createAuthClient({ userId: uPlatformAdmin, aal: "aal1" });
      const { data: platAal1Orgs } = await platAal1.from("orgs").select("id");
      expect(platAal1Orgs).toEqual([]);

      const platAal2 = createAuthClient({ userId: uPlatformAdmin, aal: "aal2" });
      const { data: platAal2Orgs } = await platAal2
        .from("orgs")
        .select("id")
        .in("id", [orgA, orgB, orgSuspended]);
      expect(platAal2Orgs?.length).toBe(3);

      // --- 5. Server-only 8 tables denied to authenticated even at AAL2 ---
      for (const table of SERVER_ONLY_8_TABLES) {
        const { error: platErr } = await platAal2.from(table).select("*").limit(1);
        expect(platErr, `platform_admin client must be denied SELECT on ${table}`).not.toBeNull();
      }

      // --- 6. Zero direct writes on all 8 dashboard tables ---
      for (const table of DASHBOARD_8_TABLES) {
        const { error: insertErr } = await adminAal2
          .from(table)
          .insert({} as never);
        expect(insertErr, `authenticated must be denied INSERT on ${table}`).not.toBeNull();
      }
      const { error: updateErr } = await adminAal2
        .from("orgs")
        .update({ name: "Hacked" })
        .eq("id", orgA);
      expect(updateErr).not.toBeNull();

      // --- 7. private schema helpers are NOT exposed via PostgREST ---
      const env = getLocalSupabaseEnv();
      const resp = await fetch(`${env.apiUrl}/rest/v1/rpc/is_platform_admin`, {
        method: "POST",
        headers: {
          apikey: env.anonKey,
          Authorization: `Bearer ${env.anonKey}`,
          "Content-Type": "application/json",
          "Accept-Profile": "private",
        },
        body: "{}",
      });
      expect(resp.status).toBeGreaterThanOrEqual(400);
    } finally {
      if (orgA || orgB || orgSuspended) {
        await admin
          .from("orgs")
          .delete()
          .in(
            "id",
            [orgA, orgB, orgSuspended].filter(Boolean),
          );
      }
      await admin.auth.admin.deleteUser(uOrgAOrganizer);
      await admin.auth.admin.deleteUser(uOrgAAdmin);
      await admin.auth.admin.deleteUser(uPlatformAdmin);
    }
  });
});
