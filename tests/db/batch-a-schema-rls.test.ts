import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createAdminClient,
  createAnonClient,
  createAuthClient,
  uniqueSlug,
  withPgClient,
} from "./helpers";

describe("Stage A1 Batch A schema, constraints, deletion triggers & RLS matrix", () => {
  it("enables RLS on win_plan_settings and field_log and verifies zero anon privileges / SELECT-only authenticated", async () => {
    await withPgClient(async (pg) => {
      const rlsRes = await pg.query<{ tablename: string; rowsecurity: boolean }>(
        `SELECT tablename, rowsecurity
         FROM pg_catalog.pg_tables
         WHERE schemaname = 'public'
           AND tablename = ANY($1::text[])
         ORDER BY tablename`,
        [["field_log", "win_plan_settings"]],
      );
      expect(rlsRes.rows).toEqual([
        { tablename: "field_log", rowsecurity: true },
        { tablename: "win_plan_settings", rowsecurity: true },
      ]);

      // Verify private.clear_field_log_links_on_event_delete() is revoked from PUBLIC, anon, authenticated.
      const trigFnRes = await pg.query<{
        proconfig: string[] | null;
        pub_exec: boolean;
        anon_exec: boolean;
        auth_exec: boolean;
      }>(
        `SELECT
           p.proconfig,
           pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
           pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
           pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'private'
           AND p.proname = 'clear_field_log_links_on_event_delete'`,
      );
      expect(trigFnRes.rows).toHaveLength(1);
      expect(trigFnRes.rows[0]!.proconfig).toContain("search_path=pg_catalog, public");
      expect(trigFnRes.rows[0]!.pub_exec).toBe(false);
      expect(trigFnRes.rows[0]!.anon_exec).toBe(false);
      expect(trigFnRes.rows[0]!.auth_exec).toBe(false);
    });

    const anon = createAnonClient();
    expect((await anon.from("win_plan_settings").select("*")).error).not.toBeNull();
    expect((await anon.from("field_log").select("*")).error).not.toBeNull();
  });

  it("enforces direct DB RLS matrix for organizer, admin (aal1/aal2), and platform_admin (aal1/aal2)", async () => {
    const admin = createAdminClient();
    const uOrganizer = (
      await admin.auth.admin.createUser({
        email: `ba-rls-org-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uAdmin = (
      await admin.auth.admin.createUser({
        email: `ba-rls-adm-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uPlatform = (
      await admin.auth.admin.createUser({
        email: `ba-rls-plat-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    let orgA = "";
    let orgB = "";

    try {
      orgA = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch A Org A",
            slug: uniqueSlug("baa"),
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
            name: "Batch A Org B",
            slug: uniqueSlug("bab"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("platform_admins").insert({ user_id: uPlatform });
      await admin.from("memberships").insert([
        { user_id: uOrganizer, org_id: orgA, role: "organizer" },
        { user_id: uAdmin, org_id: orgA, role: "admin" },
      ]);

      await admin.from("win_plan_settings").insert([
        { org_id: orgA, election_date: "2027-06-01" },
        { org_id: orgB, election_date: "2027-06-01" },
      ]);

      await admin.from("field_log").insert([
        {
          org_id: orgA,
          logged_by: uOrganizer,
          activity_date: "2026-12-20",
          activity_type: "canvass",
          volunteers_attended: 3,
          attempts: 60,
          contacts: 15,
          support_ids: 6,
          idempotency_key: `key-a-${randomUUID()}`,
        },
        {
          org_id: orgB,
          logged_by: uAdmin,
          activity_date: "2026-12-20",
          activity_type: "phonebank",
          volunteers_attended: 2,
          attempts: 40,
          contacts: 10,
          support_ids: 4,
          idempotency_key: `key-b-${randomUUID()}`,
        },
      ]);

      // 1. organizer (aal1): allowed own org only
      const orgClient = createAuthClient({ userId: uOrganizer, aal: "aal1" });
      expect((await orgClient.from("win_plan_settings").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id)).toEqual([orgA]);
      expect((await orgClient.from("field_log").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id)).toEqual([orgA]);

      // 2. admin at aal1: DENIED by RLS
      const adminAal1 = createAuthClient({ userId: uAdmin, aal: "aal1" });
      expect((await adminAal1.from("win_plan_settings").select("org_id").in("org_id", [orgA, orgB])).data).toEqual([]);
      expect((await adminAal1.from("field_log").select("org_id").in("org_id", [orgA, orgB])).data).toEqual([]);

      // 3. admin at aal2: allowed own org only
      const adminAal2 = createAuthClient({ userId: uAdmin, aal: "aal2" });
      expect((await adminAal2.from("win_plan_settings").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id)).toEqual([orgA]);
      expect((await adminAal2.from("field_log").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id)).toEqual([orgA]);

      // 4. platform_admin at aal1: DENIED by RLS
      const platAal1 = createAuthClient({ userId: uPlatform, aal: "aal1" });
      expect((await platAal1.from("win_plan_settings").select("org_id").in("org_id", [orgA, orgB])).data).toEqual([]);
      expect((await platAal1.from("field_log").select("org_id").in("org_id", [orgA, orgB])).data).toEqual([]);

      // 5. platform_admin at aal2: allowed ALL orgs
      const platAal2 = createAuthClient({ userId: uPlatform, aal: "aal2" });
      expect((await platAal2.from("win_plan_settings").select("org_id").in("org_id", [orgA, orgB])).data?.length).toBe(2);
      expect((await platAal2.from("field_log").select("org_id").in("org_id", [orgA, orgB])).data?.length).toBe(2);

      // Direct writes DENIED for authenticated even at aal2
      expect((await adminAal2.from("win_plan_settings").insert({ org_id: orgA, election_date: "2027-07-01" })).error).not.toBeNull();
      expect((await adminAal2.from("field_log").insert({} as never)).error).not.toBeNull();
      expect((await platAal2.from("win_plan_settings").update({ registered_voters: 1 }).eq("org_id", orgA)).error).not.toBeNull();
      expect((await platAal2.from("field_log").delete().eq("org_id", orgA)).error).not.toBeNull();
    } finally {
      if (orgA || orgB) {
        await admin.from("orgs").delete().in("id", [orgA, orgB].filter(Boolean));
      }
      await admin.auth.admin.deleteUser(uOrganizer);
      await admin.auth.admin.deleteUser(uAdmin);
      await admin.auth.admin.deleteUser(uPlatform);
    }
  });

  it("enforces CHECK constraints and safe shift/event/org deletion cascades on field_log", async () => {
    const admin = createAdminClient();
    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch A Cascade Org",
          slug: uniqueSlug("bacasc"),
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Link Test Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(Date.now() + 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 7200_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      // CHECK constraint failures
      expect(
        (
          await admin.from("win_plan_settings").insert({
            org_id: orgId,
            election_date: "2027-01-01",
            campaign_start_date: "2027-02-01",
          })
        ).error,
      ).not.toBeNull();

      expect(
        (
          await admin.from("field_log").insert({
            org_id: orgId,
            activity_date: "2026-12-20",
            activity_type: "canvass",
            attempts: 5,
            contacts: 6,
            support_ids: 0,
            idempotency_key: "bad-c-gt-a",
          })
        ).error,
      ).not.toBeNull();

      expect(
        (
          await admin.from("field_log").insert({
            org_id: orgId,
            activity_date: "2026-12-20",
            activity_type: "canvass",
            attempts: 10,
            contacts: 4,
            support_ids: 5,
            idempotency_key: "bad-s-gt-c",
          })
        ).error,
      ).not.toBeNull();

      expect(
        (
          await admin.from("field_log").insert({
            org_id: orgId,
            event_id: null,
            shift_id: shiftId,
            activity_date: "2026-12-20",
            activity_type: "canvass",
            attempts: 1,
            contacts: 1,
            support_ids: 0,
            idempotency_key: "bad-shift-no-event",
          })
        ).error,
      ).not.toBeNull();

      expect(
        (
          await admin.from("field_log").insert({
            org_id: orgId,
            activity_date: "2026-12-20",
            activity_type: "canvass",
            notes: "x".repeat(2001),
            idempotency_key: "bad-notes",
          })
        ).error,
      ).not.toBeNull();

      // Insert valid linked field_log row
      const logId = (
        await admin
          .from("field_log")
          .insert({
            org_id: orgId,
            event_id: eventId,
            shift_id: shiftId,
            activity_date: "2026-12-20",
            activity_type: "canvass",
            volunteers_attended: 2,
            attempts: 20,
            contacts: 5,
            support_ids: 2,
            idempotency_key: `link-${randomUUID()}`,
          })
          .select("id")
          .single()
      ).data!.id;

      // 1. Delete linked shift -> shift_id = NULL, event_id PRESERVED
      const { error: shiftDelErr } = await admin.from("shifts").delete().eq("id", shiftId);
      expect(shiftDelErr).toBeNull();
      const { data: afterShiftDel } = await admin
        .from("field_log")
        .select("event_id, shift_id")
        .eq("id", logId)
        .single();
      expect(afterShiftDel).toEqual({ event_id: eventId, shift_id: null });

      // Re-create shift & re-link to test event deletion trigger clearing BOTH
      const shift2Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(Date.now() + 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 7200_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("field_log").update({ shift_id: shift2Id }).eq("id", logId);

      // 2. Delete linked event -> trg_events_clear_field_log_links clears BOTH event_id & shift_id
      const { error: evDelErr } = await admin.from("events").delete().eq("id", eventId);
      expect(evDelErr).toBeNull();
      const { data: afterEvDel } = await admin
        .from("field_log")
        .select("event_id, shift_id")
        .eq("id", logId)
        .single();
      expect(afterEvDel).toEqual({ event_id: null, shift_id: null });

      // 3. Delete org WITH event + linked field_log row -> succeeds cleanly via cascade
      const ev2Id = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Org Cascade Event",
            event_type: "phonebank",
            location_type: "virtual",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;
      const sh2Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: ev2Id,
            starts_at: new Date(Date.now() + 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 7200_000).toISOString(),
            capacity: 5,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("field_log").insert({
        org_id: orgId,
        event_id: ev2Id,
        shift_id: sh2Id,
        activity_date: "2026-12-20",
        activity_type: "phonebank",
        attempts: 10,
        contacts: 3,
        support_ids: 1,
        idempotency_key: `casc-${randomUUID()}`,
      });

      const { error: orgDelErr } = await admin.from("orgs").delete().eq("id", orgId);
      expect(orgDelErr).toBeNull();
    } catch (err) {
      await admin.from("orgs").delete().eq("id", orgId);
      throw err;
    }
  });
});
