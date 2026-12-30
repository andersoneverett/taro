import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createAnonClient,
  createAuthClient,
  TEST_TOKEN_SECRETS,
  withPgClient,
} from "./helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

function manageHash(tokenId: string): string {
  return deriveVersionedToken({
    purpose: "manage",
    rowId: tokenId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C2 Stage C2-1: Calling Engine & Shift Debrief Schema, RLS & RPCs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  async function createTestOrg(prefix: string, timezone = "America/New_York") {
    const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
    const { data, error } = await admin
      .from("orgs")
      .insert({
        name: `C2 Test ${slug}`,
        slug,
        timezone,
        status: "active",
      })
      .select("id")
      .single();
    if (error || !data) throw error ?? new Error("createTestOrg failed");
    createdOrgIds.push(data.id);
    return data.id;
  }

  async function createTestUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createTestUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    doNotCall?: boolean;
    doNotContact?: boolean;
    badPhone?: boolean;
  }) {
    const id = randomUUID();
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email: (
        params.email ??
        `${params.firstName.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`
      ).toLowerCase(),
      phone: params.phone === undefined ? "+15551234567" : params.phone,
      notes: "",
      do_not_call: params.doNotCall ?? false,
      do_not_call_at: params.doNotCall ? new Date().toISOString() : null,
      do_not_contact: params.doNotContact ?? false,
      do_not_contact_at: params.doNotContact ? new Date().toISOString() : null,
      bad_phone: params.badPhone ?? false,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw new Error(`insertPerson failed: ${error.message}`);
    return id;
  }

  async function getOrgToday(orgId: string): Promise<string> {
    return withPgClient(async (pg) => {
      const res = await pg.query<{ d: string }>(
        `SELECT ((now() AT TIME ZONE o.timezone)::date)::text AS d FROM public.orgs o WHERE o.id = $1`,
        [orgId],
      );
      return res.rows[0]!.d;
    });
  }

  let orgAId = "";
  let orgAToday = "";
  let adminA!: { id: string; email: string };
  let organizerA!: { id: string; email: string };
  let organizer2A!: { id: string; email: string };
  let callTimeA!: { id: string; email: string };
  let platAdmin!: { id: string; email: string };
  let supporterA!: { id: string; email: string };
  let supporterAPersonId = "";
  let organizerAPersonId = "";

  let volScriptId = "";
  let ctScriptId = "";
  let volSessionId = "";
  let ctSessionId = "";
  let targetEventId = "";
  let openShiftId = "";
  let fullShiftId = "";

  beforeAll(async () => {
    orgAId = await createTestOrg("c2-a");
    orgAToday = await getOrgToday(orgAId);

    [adminA, organizerA, organizer2A, callTimeA, platAdmin, supporterA] =
      await Promise.all([
        createTestUser("c2-adm"),
        createTestUser("c2-org1"),
        createTestUser("c2-org2"),
        createTestUser("c2-ct"),
        createTestUser("c2-plat"),
        createTestUser("c2-sup"),
      ]);

    const { error: mErr } = await admin.from("memberships").insert([
      { org_id: orgAId, user_id: adminA.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: organizerA.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: organizer2A.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: callTimeA.id, role: "organizer", can_call_time: true },
    ]);
    if (mErr) throw mErr;

    await admin.from("platform_admins").insert({ user_id: platAdmin.id });

    supporterAPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sam",
      lastName: "Supporter",
      email: supporterA.email,
      phone: "+15551110001",
    });
    organizerAPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Ori",
      lastName: "Organizer",
      email: organizerA.email,
      phone: "+15551110002",
    });

    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: supporterAPersonId, user_id: supporterA.id },
      { org_id: orgAId, person_id: organizerAPersonId, user_id: organizerA.id },
    ]);

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C2 Recruitment Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    targetEventId = ev!.id;

    const { data: shifts } = await admin
      .from("shifts")
      .insert([
        {
          org_id: orgAId,
          event_id: targetEventId,
          starts_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
          ends_at: new Date(Date.now() + 2 * 86400_000 + 3600_000).toISOString(),
          capacity: 5,
        },
        {
          org_id: orgAId,
          event_id: targetEventId,
          starts_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
          ends_at: new Date(Date.now() + 3 * 86400_000 + 3600_000).toISOString(),
          capacity: 1,
        },
      ])
      .select("id, capacity");
    openShiftId = shifts!.find((s) => s.capacity === 5)!.id;
    fullShiftId = shifts!.find((s) => s.capacity === 1)!.id;

    // Fill the capacity-1 shift
    const fillerId = await insertPerson({
      orgId: orgAId,
      firstName: "Fill",
      lastName: "Person",
      phone: "+15551110099",
    });
    await admin.from("rsvps").insert({
      org_id: orgAId,
      event_id: targetEventId,
      shift_id: fullShiftId,
      person_id: fillerId,
      status: "confirmed",
    });

    // Create baseline scripts & sessions
    const vsRes = await admin.rpc("create_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_script_type: "volunteer_recruitment",
      p_title: "Base Volunteer Script",
      p_body: "Hi, can you canvass this weekend?",
    });
    if (vsRes.error) throw vsRes.error;
    volScriptId = (vsRes.data as { script: { id: string } }).script.id;

    const csRes = await admin.rpc("create_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_script_type: "call_time",
      p_title: "Base Call Time Script",
      p_body: "Hi, can you contribute $250?",
    });
    if (csRes.error) throw csRes.error;
    ctScriptId = (csRes.data as { script: { id: string } }).script.id;

    const vSess = await admin.rpc("create_call_session", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_type: "volunteer_recruitment",
      p_title: "Base Volunteer Session",
      p_script_id: volScriptId,
      p_target_event_id: targetEventId,
      p_max_attempts: 2,
    });
    if (vSess.error) throw vSess.error;
    volSessionId = (vSess.data as { id: string }).id;

    const cSess = await admin.rpc("create_call_session", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_session_type: "call_time",
      p_title: "Base Call Time Session",
      p_script_id: ctScriptId,
      p_max_attempts: 2,
    });
    if (cSess.error) throw cSess.error;
    ctSessionId = (cSess.data as { id: string }).id;
  });

  afterAll(async () => {
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
  });

  it("enforces direct PostgREST RLS isolation across all 6 C2 tables and denies writes", async () => {
    const pVol = await insertPerson({ orgId: orgAId, firstName: "Vol", lastName: "Rls" });
    const pCt = await insertPerson({ orgId: orgAId, firstName: "Ct", lastName: "Rls" });

    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: volSessionId,
      p_person_ids: [pVol],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_session_id: ctSessionId,
      p_person_ids: [pCt],
    });

    const anon = createAnonClient();
    const suppClient = createAuthClient({ userId: supporterA.id, aal: "aal2", email: supporterA.email });
    const orgClient = createAuthClient({ userId: organizerA.id, aal: "aal1", email: organizerA.email });
    const ctAal1Client = createAuthClient({ userId: callTimeA.id, aal: "aal1", email: callTimeA.email });
    const ctAal2Client = createAuthClient({ userId: callTimeA.id, aal: "aal2", email: callTimeA.email });
    const adminClient = createAuthClient({ userId: adminA.id, aal: "aal2", email: adminA.email });

    const allTables = [
      "call_scripts",
      "call_script_versions",
      "call_sessions",
      "call_queue_items",
      "call_results",
      "shift_debriefs",
    ] as const;

    for (const table of allTables) {
      const anonRes = await anon.from(table).select("*");
      expect(anonRes.error, `anon SELECT ${table} must error`).not.toBeNull();

      const suppRes = await suppClient.from(table).select("*").eq("org_id", orgAId);
      expect(suppRes.data ?? [], `supporter SELECT ${table} must return 0 rows`).toHaveLength(0);

      const writeRes = await adminClient
        .from(table)
        .delete()
        .eq("org_id", orgAId);
      expect(writeRes.error, `direct DELETE ${table} must be denied`).not.toBeNull();
    }

    // Seed one shift debrief so organizer/admin can see it
    await admin.rpc("create_shift_debrief", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_debrief_date: orgAToday,
      p_turnout_vibe: "strong",
      p_issue_tags: ["housing"],
      p_standout_volunteers: "SECRET_VOL_NAME",
    });

    // Non-financial organizer & can_call_time (aal1) see volunteer_recruitment only
    for (const client of [orgClient, ctAal1Client]) {
      const scripts = await client.from("call_scripts").select("id, script_type").eq("org_id", orgAId);
      expect(scripts.data?.every((s) => s.script_type === "volunteer_recruitment")).toBe(true);
      expect(scripts.data?.some((s) => s.id === ctScriptId)).toBe(false);

      const versions = await client.from("call_script_versions").select("script_id, script_type").eq("org_id", orgAId);
      expect(versions.data?.every((v) => v.script_type === "volunteer_recruitment")).toBe(true);

      const sessions = await client.from("call_sessions").select("id, session_type").eq("org_id", orgAId);
      expect(sessions.data?.every((s) => s.session_type === "volunteer_recruitment")).toBe(true);
      expect(sessions.data?.some((s) => s.id === ctSessionId)).toBe(false);

      const qItems = await client.from("call_queue_items").select("session_type").eq("org_id", orgAId);
      expect(qItems.data?.every((q) => q.session_type === "volunteer_recruitment")).toBe(true);

      const debriefs = await client.from("shift_debriefs").select("id").eq("org_id", orgAId);
      expect((debriefs.data ?? []).length).toBeGreaterThanOrEqual(1);
    }

    // can_call_time (aal2) & admin (aal2) see call_time rows as well
    for (const client of [ctAal2Client, adminClient]) {
      const scripts = await client.from("call_scripts").select("id").eq("org_id", orgAId);
      expect(scripts.data?.some((s) => s.id === ctScriptId)).toBe(true);

      const sessions = await client.from("call_sessions").select("id").eq("org_id", orgAId);
      expect(sessions.data?.some((s) => s.id === ctSessionId)).toBe(true);
    }
  });

  it("blocks financial saved segments on volunteer_recruitment sessions and queues even for admin (aal2)", async () => {
    const finSegRes = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: `C2 Fin Seg ${randomUUID().slice(0, 6)}`,
      p_description: "Donor segment",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    if (finSegRes.error) throw finSegRes.error;
    const finSegId = finSegRes.data!.id;

    // create_call_session rejected with 42501 even for admin (aal2)
    const badSess = await admin.rpc("create_call_session", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_type: "volunteer_recruitment",
      p_title: "Blocked Financial Vol Session",
      p_source_segment_id: finSegId,
    });
    expect(badSess.error?.code).toBe("42501");

    // populate_call_session_queue rejected with 42501 even for admin (aal2)
    const badPop = await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_id: volSessionId,
      p_segment_id: finSegId,
    });
    expect(badPop.error?.code).toBe("42501");

    // Allowed on call_time session for admin (aal2)
    const okCtPop = await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_id: ctSessionId,
      p_segment_id: finSegId,
    });
    expect(okCtPop.error).toBeNull();
  });

  it("versions call scripts cleanly and enforces admin (aal2)-only archiving", async () => {
    const created = await admin.rpc("create_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_script_type: "volunteer_recruitment",
      p_title: "Versioned Script",
      p_body: "Body v1",
    });
    expect(created.error).toBeNull();
    const scriptId = (created.data as { script: { id: string } }).script.id;

    // Title-only edit keeps version 1
    const titleEdit = await admin.rpc("update_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_script_id: scriptId,
      p_title: "Versioned Script Renamed",
    });
    expect(titleEdit.error).toBeNull();
    expect((titleEdit.data as { script: { current_version_number: number } }).script.current_version_number).toBe(1);

    // Body edit bumps version to 2
    const bodyEdit = await admin.rpc("update_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_script_id: scriptId,
      p_body: "Body v2",
    });
    expect(bodyEdit.error).toBeNull();
    expect((bodyEdit.data as { script: { current_version_number: number } }).script.current_version_number).toBe(2);

    // Organizer cannot archive
    const orgArchive = await admin.rpc("update_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_script_id: scriptId,
      p_status: "archived",
    });
    expect(orgArchive.error?.code).toBe("42501");

    // Admin (aal2) can archive
    const adminArchive = await admin.rpc("update_call_script", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_script_id: scriptId,
      p_status: "archived",
    });
    expect(adminArchive.error).toBeNull();
    expect((adminArchive.data as { script: { status: string } }).script.status).toBe("archived");
  });

  it("skips DNC, bad_phone, empty phone, and duplicates when populating a queue", async () => {
    const sessRes = await admin.rpc("create_call_session", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_type: "volunteer_recruitment",
      p_title: "Queue Filter Session",
      p_script_id: volScriptId,
    });
    const sessId = (sessRes.data as { id: string }).id;

    const pOk = await insertPerson({ orgId: orgAId, firstName: "Ok", lastName: "Caller" });
    const pDnc = await insertPerson({ orgId: orgAId, firstName: "Dnc", lastName: "Caller", doNotCall: true });
    const pContactDnc = await insertPerson({ orgId: orgAId, firstName: "NoC", lastName: "Caller", doNotContact: true });
    const pBadPhone = await insertPerson({ orgId: orgAId, firstName: "Bad", lastName: "Phone", badPhone: true });
    const pNoPhone = await insertPerson({ orgId: orgAId, firstName: "No", lastName: "Phone", phone: null });

    const pop1 = await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: sessId,
      p_person_ids: [pOk, pDnc, pContactDnc, pBadPhone, pNoPhone],
    });
    expect(pop1.error).toBeNull();
    expect(pop1.data).toEqual({
      added: 1,
      skipped_already_queued: 0,
      skipped_dnc: 2,
      skipped_bad_phone: 1,
      skipped_no_phone: 1,
      remaining_eligible: 0,
    });

    const pop2 = await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: sessId,
      p_person_ids: [pOk],
    });
    expect(pop2.data).toMatchObject({
      added: 0,
      skipped_already_queued: 1,
    });
  });

  it("enforces org-wide cross-session single-lease guard, sticky reload, heartbeat, and user-deletion lease release", async () => {
    const sharedPerson = await insertPerson({
      orgId: orgAId,
      firstName: "Shared",
      lastName: "Lead",
    });

    const s1 = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: organizerA.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "Lease Session 1",
        })
      ).data as { id: string }
    ).id;
    const s2 = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: organizer2A.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "Lease Session 2",
        })
      ).data as { id: string }
    ).id;

    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: s1,
      p_person_ids: [sharedPerson],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizer2A.id,
      p_actor_aal: "aal1",
      p_session_id: s2,
      p_person_ids: [sharedPerson],
    });

    // Ephemeral caller user to test auth.users deletion trigger
    const tempCaller = await createTestUser("c2-tmpcall");
    await admin.from("memberships").insert({
      org_id: orgAId,
      user_id: tempCaller.id,
      role: "organizer",
      can_call_time: false,
    });

    const claim1 = await admin.rpc("claim_next_call_queue_item", {
      p_org_id: orgAId,
      p_actor_user_id: tempCaller.id,
      p_actor_aal: "aal1",
      p_session_id: s1,
    });
    expect(claim1.error).toBeNull();
    const item1 = (claim1.data as { item: { id: string; lease_expires_at: string } }).item;
    expect(item1).not.toBeNull();

    // Sticky reload returns same item
    const sticky = await admin.rpc("claim_next_call_queue_item", {
      p_org_id: orgAId,
      p_actor_user_id: tempCaller.id,
      p_actor_aal: "aal1",
      p_session_id: s1,
    });
    expect((sticky.data as { item: { id: string } }).item.id).toBe(item1.id);

    // Org-wide single-lease guard: organizer2A claiming in s2 gets NULL
    const claim2 = await admin.rpc("claim_next_call_queue_item", {
      p_org_id: orgAId,
      p_actor_user_id: organizer2A.id,
      p_actor_aal: "aal1",
      p_session_id: s2,
    });
    expect((claim2.data as { item: null }).item).toBeNull();

    // Heartbeat succeeds for lease holder, fails lease_lost for another caller
    const hbOk = await admin.rpc("heartbeat_call_queue_lease", {
      p_org_id: orgAId,
      p_actor_user_id: tempCaller.id,
      p_actor_aal: "aal1",
      p_queue_item_id: item1.id,
    });
    expect(hbOk.error).toBeNull();

    const hbBad = await admin.rpc("heartbeat_call_queue_lease", {
      p_org_id: orgAId,
      p_actor_user_id: organizer2A.id,
      p_actor_aal: "aal1",
      p_queue_item_id: item1.id,
    });
    expect(hbBad.error?.message).toContain("lease_lost");

    // Deleting auth.users row triggers trg_call_queue_release_on_caller_null cleanly
    const delUserRes = await admin.auth.admin.deleteUser(tempCaller.id);
    expect(delUserRes.error).toBeNull();

    const { data: released } = await admin
      .from("call_queue_items")
      .select("status, leased_by, lease_expires_at")
      .eq("id", item1.id)
      .single();
    expect(released).toEqual({
      status: "pending",
      leased_by: null,
      lease_expires_at: null,
    });
  });

  it("handles record_call_result idempotency, mid-call revocation, outreach_touch rules, callbacks, DNC cascade, wrong_number, inline RSVP + shift_full lease preservation, and pledges", async () => {
    // 1. Idempotency replay & conflict + outreach_touch only on answered_*
    const pConn = await insertPerson({ orgId: orgAId, firstName: "Con", lastName: "Nected" });
    const pNoAns = await insertPerson({ orgId: orgAId, firstName: "No", lastName: "Answer" });
    const pCb = await insertPerson({ orgId: orgAId, firstName: "Call", lastName: "Back" });
    const pWrong = await insertPerson({ orgId: orgAId, firstName: "Wrong", lastName: "Num" });
    const pDnc = await insertPerson({ orgId: orgAId, firstName: "Dnc", lastName: "Cascade" });
    const pRsvp = await insertPerson({ orgId: orgAId, firstName: "Rsvp", lastName: "Inline" });

    const sMain = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: organizerA.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "Result Rules Session",
          p_script_id: volScriptId,
          p_target_event_id: targetEventId,
          p_max_attempts: 2,
        })
      ).data as { id: string }
    ).id;
    const sDncOther = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: organizerA.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "DNC Secondary Session",
        })
      ).data as { id: string }
    ).id;

    // Helper to lease a specific person cleanly by creating single-item queue inserts
    async function leasePersonInSession(sessionId: string, personId: string, userId: string, aal: string) {
      await admin.rpc("populate_call_session_queue", {
        p_org_id: orgAId,
        p_actor_user_id: userId,
        p_actor_aal: aal,
        p_session_id: sessionId,
        p_person_ids: [personId],
      });
      // Release any other pending rows temporarily? Easier: insert directly via RPC claim in order
      const c = await admin.rpc("claim_next_call_queue_item", {
        p_org_id: orgAId,
        p_actor_user_id: userId,
        p_actor_aal: aal,
        p_session_id: sessionId,
      });
      if (c.error) throw c.error;
      return (c.data as { item: { id: string; person_id: string } }).item;
    }

    // Populate sMain in order
    const iConn = await leasePersonInSession(sMain, pConn, organizerA.id, "aal1");
    expect(iConn.person_id).toBe(pConn);

    const idemKey = `idem-${randomUUID()}`;
    const r1 = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iConn.id,
      p_idempotency_key: idemKey,
      p_disposition: "answered_positive",
      p_notes: "Great chat",
    });
    expect(r1.error).toBeNull();
    expect((r1.data as { status: string }).status).toBe("recorded");

    // Exact replay -> duplicate
    const r1Dup = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iConn.id,
      p_idempotency_key: idemKey,
      p_disposition: "answered_positive",
      p_notes: "Great chat",
    });
    expect(r1Dup.error).toBeNull();
    expect((r1Dup.data as { status: string }).status).toBe("duplicate");

    // Mismatched payload -> idempotency_conflict
    const r1Conflict = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iConn.id,
      p_idempotency_key: idemKey,
      p_disposition: "answered_declined",
      p_notes: "Different",
    });
    expect(r1Conflict.error?.message).toContain("idempotency_conflict");

    // outreach_touch created once for answered_positive (staff_only)
    const { data: connActs } = await admin
      .from("supporter_activities")
      .select("activity_type, visibility, status")
      .eq("org_id", orgAId)
      .eq("person_id", pConn);
    expect(connActs).toEqual([
      { activity_type: "outreach_touch", visibility: "staff_only", status: "completed" },
    ]);

    // no_answer: requeues with not_before & does NOT create outreach_touch
    const iNoAns = await leasePersonInSession(sMain, pNoAns, organizerA.id, "aal1");
    await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iNoAns.id,
      p_idempotency_key: `idem-${randomUUID()}`,
      p_disposition: "no_answer",
    });
    const { data: noAnsActs } = await admin
      .from("supporter_activities")
      .select("id")
      .eq("org_id", orgAId)
      .eq("person_id", pNoAns);
    expect(noAnsActs ?? []).toHaveLength(0);
    const { data: noAnsItem } = await admin
      .from("call_queue_items")
      .select("status, attempt_count, not_before")
      .eq("id", iNoAns.id)
      .single();
    expect(noAnsItem?.status).toBe("pending");
    expect(noAnsItem?.attempt_count).toBe(1);
    expect(noAnsItem?.not_before).not.toBeNull();

    // callback grace attempt (max_attempts = 2, attempt_count = 2 still requeues!)
    const iCb = await leasePersonInSession(sMain, pCb, organizerA.id, "aal1");
    await admin
      .from("call_queue_items")
      .update({ attempt_count: 1 })
      .eq("id", iCb.id);
    const cbAt = new Date(Date.now() + 2 * 3600_000).toISOString();
    await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iCb.id,
      p_idempotency_key: `idem-${randomUUID()}`,
      p_disposition: "callback",
      p_callback_at: cbAt,
    });
    const { data: cbItem } = await admin
      .from("call_queue_items")
      .select("status, attempt_count, not_before")
      .eq("id", iCb.id)
      .single();
    expect(cbItem?.status).toBe("pending");
    expect(cbItem?.attempt_count).toBe(2);
    expect(cbItem?.not_before).not.toBeNull();
    const { data: cbActs } = await admin
      .from("supporter_activities")
      .select("id")
      .eq("org_id", orgAId)
      .eq("person_id", pCb);
    expect(cbActs ?? []).toHaveLength(0);

    // wrong_number marks bad_phone = true & NO outreach_touch
    const iWrong = await leasePersonInSession(sMain, pWrong, organizerA.id, "aal1");
    await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iWrong.id,
      p_idempotency_key: `idem-${randomUUID()}`,
      p_disposition: "wrong_number",
    });
    const { data: wrongPerson } = await admin
      .from("people")
      .select("bad_phone")
      .eq("id", pWrong)
      .single();
    expect(wrongPerson?.bad_phone).toBe(true);
    const { data: wrongActs } = await admin
      .from("supporter_activities")
      .select("id")
      .eq("org_id", orgAId)
      .eq("person_id", pWrong);
    expect(wrongActs ?? []).toHaveLength(0);

    // do_not_call cascades suppression across ALL org sessions & NO outreach_touch
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: sDncOther,
      p_person_ids: [pDnc],
    });
    const iDnc = await leasePersonInSession(sMain, pDnc, organizerA.id, "aal1");
    await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iDnc.id,
      p_idempotency_key: `idem-${randomUUID()}`,
      p_disposition: "do_not_call",
    });
    const { data: dncPerson } = await admin
      .from("people")
      .select("do_not_call")
      .eq("id", pDnc)
      .single();
    expect(dncPerson?.do_not_call).toBe(true);
    const { data: otherQ } = await admin
      .from("call_queue_items")
      .select("status")
      .eq("session_id", sDncOther)
      .eq("person_id", pDnc)
      .single();
    expect(otherQ?.status).toBe("dnc_suppressed");
    const { data: dncActs } = await admin
      .from("supporter_activities")
      .select("id")
      .eq("org_id", orgAId)
      .eq("person_id", pDnc);
    expect(dncActs ?? []).toHaveLength(0);

    // Inline shift RSVP: shift_full rolls back & PRESERVES caller lease!
    const iRsvp = await leasePersonInSession(sMain, pRsvp, organizerA.id, "aal1");
    const tokFull = randomUUID();
    const rFull = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iRsvp.id,
      p_idempotency_key: `idem-full-${randomUUID()}`,
      p_disposition: "answered_positive",
      p_rsvp_shift_id: fullShiftId,
      p_manage_token_id: tokFull,
      p_manage_hash: manageHash(tokFull),
      p_manage_key_ver: 1,
    });
    expect(rFull.error?.message).toContain("shift_full");

    const { data: stillLeased } = await admin
      .from("call_queue_items")
      .select("status, leased_by")
      .eq("id", iRsvp.id)
      .single();
    expect(stillLeased?.status).toBe("leased");
    expect(stillLeased?.leased_by).toBe(organizerA.id);

    // Retry with open shift succeeds atomically
    const tokOpen = randomUUID();
    const rOpen = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: iRsvp.id,
      p_idempotency_key: `idem-open-${randomUUID()}`,
      p_disposition: "answered_positive",
      p_rsvp_shift_id: openShiftId,
      p_manage_token_id: tokOpen,
      p_manage_hash: manageHash(tokOpen),
      p_manage_key_ver: 1,
    });
    expect(rOpen.error).toBeNull();
    const outboxId = (rOpen.data as { outbox_id: string | null }).outbox_id;
    expect(outboxId).not.toBeNull();

    const { data: rsvpRow } = await admin
      .from("rsvps")
      .select("status")
      .eq("shift_id", openShiftId)
      .eq("person_id", pRsvp)
      .single();
    expect(rsvpRow?.status).toBe("confirmed");

    // Call time pledge creates donation_pledge (planned, staff_only) & NO outreach_touch;
    // revoked can_call_time fails mid-call save!
    const pDonor = await insertPerson({ orgId: orgAId, firstName: "Do", lastName: "Nor" });
    const ctSess2 = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: callTimeA.id,
          p_actor_aal: "aal2",
          p_session_type: "call_time",
          p_title: "Mid-call revocation session",
          p_script_id: ctScriptId,
        })
      ).data as { id: string }
    ).id;
    const iDonor = await leasePersonInSession(ctSess2, pDonor, callTimeA.id, "aal2");

    // Revoke can_call_time mid-call
    await admin
      .from("memberships")
      .update({ can_call_time: false })
      .eq("org_id", orgAId)
      .eq("user_id", callTimeA.id);

    const revokedSave = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_queue_item_id: iDonor.id,
      p_idempotency_key: `idem-rev-${randomUUID()}`,
      p_disposition: "answered_positive",
      p_pledge_amount_cents: 50000,
    });
    expect(revokedSave.error?.code).toBe("42501");

    // Restore can_call_time and save pledge
    await admin
      .from("memberships")
      .update({ can_call_time: true })
      .eq("org_id", orgAId)
      .eq("user_id", callTimeA.id);

    const okPledge = await admin.rpc("record_call_result", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_queue_item_id: iDonor.id,
      p_idempotency_key: `idem-pl-${randomUUID()}`,
      p_disposition: "answered_positive",
      p_pledge_amount_cents: 50000,
    });
    expect(okPledge.error).toBeNull();

    const { data: donorActs } = await admin
      .from("supporter_activities")
      .select("activity_type, status, amount_cents, visibility")
      .eq("org_id", orgAId)
      .eq("person_id", pDonor);
    expect(donorActs).toEqual([
      {
        activity_type: "donation_pledge",
        status: "planned",
        amount_cents: 50000,
        visibility: "staff_only",
      },
    ]);

    // Summary checks (platform_admin can read non-financial; call_time needs financial auth)
    const ctSummaryDenied = await admin.rpc("get_call_session_summary", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: ctSess2,
    });
    expect(ctSummaryDenied.error?.code).toBe("42501");

    const ctSummaryOk = await admin.rpc("get_call_session_summary", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_session_id: ctSess2,
    });
    expect((ctSummaryOk.data as { total_pledged_cents: number }).total_pledged_cents).toBe(50000);
  });

  it("enforces shift_debriefs RBAC, event deletion trigger, and zero-PII get_weekly_digest_stats", async () => {
    const digestOrgId = await createTestOrg("c2-dig");
    const today = await getOrgToday(digestOrgId);
    await admin.from("memberships").insert([
      { org_id: digestOrgId, user_id: adminA.id, role: "admin", can_call_time: false },
      { org_id: digestOrgId, user_id: organizerA.id, role: "organizer", can_call_time: false },
      { org_id: digestOrgId, user_id: organizer2A.id, role: "organizer", can_call_time: false },
    ]);

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: digestOrgId,
        title: "Debrief Delete Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    const { data: sh } = await admin
      .from("shifts")
      .insert({
        org_id: digestOrgId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() + 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 86400_000 + 3600_000).toISOString(),
        capacity: 10,
      })
      .select("id")
      .single();

    // Future date rejected
    const futureDate = "2099-01-01";
    const badFuture = await admin.rpc("create_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_debrief_date: futureDate,
      p_turnout_vibe: "steady",
    });
    expect(badFuture.error?.code).toBe("22023");

    // platform_admin write denied
    const platWrite = await admin.rpc("create_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: platAdmin.id,
      p_actor_aal: "aal2",
      p_debrief_date: today,
      p_turnout_vibe: "strong",
    });
    expect(platWrite.error?.code).toBe("42501");

    const created = await admin.rpc("create_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_debrief_date: today,
      p_turnout_vibe: "strong",
      p_issue_tags: ["housing", "taxes"],
      p_issue_notes: "SECRET_ISSUE_NOTE",
      p_turf_blockers: "SECRET_TURF_BLOCKER",
      p_standout_volunteers: "SECRET_STANDOUT_NAME",
      p_general_notes: "SECRET_GENERAL_NOTE",
      p_event_id: ev!.id,
      p_shift_id: sh!.id,
    });
    expect(created.error).toBeNull();
    const debriefId = created.data!.id;

    // Another organizer cannot edit
    const otherEdit = await admin.rpc("update_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizer2A.id,
      p_actor_aal: "aal1",
      p_debrief_id: debriefId,
      p_debrief_date: today,
      p_turnout_vibe: "tough",
    });
    expect(otherEdit.error?.code).toBe("42501");

    // Organizer cannot delete
    const orgDel = await admin.rpc("delete_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_debrief_id: debriefId,
    });
    expect(orgDel.error?.code).toBe("42501");

    // Deleting event clears BOTH event_id and shift_id cleanly
    const evDel = await admin.from("events").delete().eq("id", ev!.id);
    expect(evDel.error).toBeNull();
    const { data: afterEvDel } = await admin
      .from("shift_debriefs")
      .select("event_id, shift_id")
      .eq("id", debriefId)
      .single();
    expect(afterEvDel).toEqual({ event_id: null, shift_id: null });

    // Seed one volunteer_recruitment call result and one call_time result
    const pVol = await insertPerson({ orgId: digestOrgId, firstName: "V", lastName: "Call" });
    const pCt = await insertPerson({ orgId: digestOrgId, firstName: "C", lastName: "Call" });
    const vs = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: digestOrgId,
          p_actor_user_id: organizerA.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "Digest Vol Sess",
        })
      ).data as { id: string }
    ).id;
    const cs = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: digestOrgId,
          p_actor_user_id: adminA.id,
          p_actor_aal: "aal2",
          p_session_type: "call_time",
          p_title: "Digest CT Sess",
        })
      ).data as { id: string }
    ).id;
    await admin.rpc("populate_call_session_queue", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: vs,
      p_person_ids: [pVol],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: digestOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_id: cs,
      p_person_ids: [pCt],
    });
    const qv = ((await admin.rpc("claim_next_call_queue_item", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_session_id: vs,
    })).data as { item: { id: string } }).item;
    const qc = ((await admin.rpc("claim_next_call_queue_item", {
      p_org_id: digestOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_id: cs,
    })).data as { item: { id: string } }).item;

    await admin.rpc("record_call_result", {
      p_org_id: digestOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_queue_item_id: qv.id,
      p_idempotency_key: `dig-v-${randomUUID()}`,
      p_disposition: "answered_positive",
    });
    await admin.rpc("record_call_result", {
      p_org_id: digestOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_queue_item_id: qc.id,
      p_idempotency_key: `dig-c-${randomUUID()}`,
      p_disposition: "answered_positive",
      p_pledge_amount_cents: 99900,
    });

    const stats = await admin.rpc("get_weekly_digest_stats", { p_org_id: digestOrgId });
    expect(stats.error).toBeNull();
    const raw = JSON.stringify(stats.data);
    for (const secret of [
      "SECRET_ISSUE_NOTE",
      "SECRET_TURF_BLOCKER",
      "SECRET_STANDOUT_NAME",
      "SECRET_GENERAL_NOTE",
      "99900",
    ]) {
      expect(raw).not.toContain(secret);
    }

    const parsed = stats.data as {
      last_7d_debriefs: {
        debrief_count: number;
        vibe_counts: { strong: number; steady: number; tough: number };
        top_issue_tags: Array<{ tag: string; count: number }>;
      };
      last_7d_volunteer_calls: {
        attempts: number;
        connected: number;
        rsvps_booked: number;
      };
    };
    expect(parsed.last_7d_debriefs.debrief_count).toBe(1);
    expect(parsed.last_7d_debriefs.vibe_counts.strong).toBe(1);
    expect(parsed.last_7d_debriefs.top_issue_tags).toEqual([
      { tag: "housing", count: 1 },
      { tag: "taxes", count: 1 },
    ]);
    expect(parsed.last_7d_volunteer_calls).toEqual({
      attempts: 1,
      connected: 1,
      rsvps_booked: 0,
    });

    // Admin (aal2) can delete debrief
    const admDel = await admin.rpc("delete_shift_debrief", {
      p_org_id: digestOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_debrief_id: debriefId,
    });
    expect(admDel.error).toBeNull();
  });
});
