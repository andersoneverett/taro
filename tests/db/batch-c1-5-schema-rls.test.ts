import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createAdminClient,
  createAnonClient,
  createAuthClient,
  TEST_TOKEN_SECRETS,
  withPgClient,
} from "./helpers";

function uniqueSlug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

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

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

describe("Batch C1.5 Stage C1.5-1: CRM Seams Schema, RLS & RPCs", () => {
  const admin = createAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSuppressions: string[] = [];

  async function createTestUser(prefix: string): Promise<{
    id: string;
    email: string;
  }> {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new Error(`Failed creating test user: ${error?.message}`);
    }
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function createTestOrg(
    prefix: string,
    status: "active" | "suspended" = "active",
    timezone = "America/New_York",
  ): Promise<string> {
    const { data, error } = await admin
      .from("orgs")
      .insert({
        name: `Org ${prefix}`,
        slug: uniqueSlug(prefix),
        timezone,
        status,
      })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`Failed creating test org: ${error?.message}`);
    }
    createdOrgIds.push(data.id);
    return data.id;
  }

  async function getOrgToday(orgId: string): Promise<string> {
    const rows = await withPgClient(async (pg) => {
      const res = await pg.query<{ today: string }>(
        `SELECT ((now() AT TIME ZONE o.timezone)::date)::text AS today
         FROM public.orgs o
         WHERE o.id = $1`,
        [orgId],
      );
      return res.rows;
    });
    return rows[0]!.today;
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    createdAt?: string;
    remindersOptOut?: boolean;
    doNotCall?: boolean;
    doNotContact?: boolean;
    badEmail?: boolean;
    badPhone?: boolean;
    referralCode?: string | null;
    sourceCode?: string | null;
  }): Promise<string> {
    const id = randomUUID();
    const email = (
      params.email ?? `${params.firstName.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`
    ).toLowerCase();
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email,
      phone: params.phone ?? null,
      notes: "",
      reminders_opt_out: params.remindersOptOut ?? false,
      do_not_call: params.doNotCall ?? false,
      do_not_call_at: params.doNotCall ? new Date().toISOString() : null,
      do_not_contact: params.doNotContact ?? false,
      do_not_contact_at: params.doNotContact ? new Date().toISOString() : null,
      bad_email: params.badEmail ?? false,
      bad_phone: params.badPhone ?? false,
      referral_code: params.referralCode ?? null,
      source_code: params.sourceCode ?? null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
      created_at: params.createdAt ?? new Date().toISOString(),
    });
    if (error) throw new Error(`Failed inserting person: ${error.message}`);
    return id;
  }

  let orgAId = "";
  let orgBId = "";
  let orgAToday = "";
  let adminA!: { id: string; email: string };
  let organizerA!: { id: string; email: string };
  let callTimeA!: { id: string; email: string };
  let supporterA!: { id: string; email: string };
  let supporterAPersonId = "";
  let ownerPersonId = "";
  let ownerUser!: { id: string; email: string };
  let ownerMembershipId = "";

  beforeAll(async () => {
    orgAId = await createTestOrg("c15-a");
    orgBId = await createTestOrg("c15-b");
    orgAToday = await getOrgToday(orgAId);

    adminA = await createTestUser("c15-adma");
    organizerA = await createTestUser("c15-orga");
    callTimeA = await createTestUser("c15-cta");
    supporterA = await createTestUser("c15-supa");
    ownerUser = await createTestUser("c15-own");

    const { data: mRows, error: mErr } = await admin
      .from("memberships")
      .insert([
        { org_id: orgAId, user_id: adminA.id, role: "admin", can_call_time: false },
        { org_id: orgAId, user_id: organizerA.id, role: "organizer", can_call_time: false },
        { org_id: orgAId, user_id: callTimeA.id, role: "organizer", can_call_time: true },
        { org_id: orgAId, user_id: ownerUser.id, role: "organizer", can_call_time: false },
      ])
      .select("id, user_id");
    if (mErr || !mRows) throw mErr;
    ownerMembershipId = mRows.find((m) => m.user_id === ownerUser.id)!.id;

    supporterAPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sam",
      lastName: "Supporter",
      email: supporterA.email,
      phone: "+15551230001",
    });
    ownerPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Olivia",
      lastName: "Owner",
      email: ownerUser.email,
    });

    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: supporterAPersonId, user_id: supporterA.id },
      { org_id: orgAId, person_id: ownerPersonId, user_id: ownerUser.id },
    ]);
  });

  afterAll(async () => {
    if (createdSuppressions.length > 0) {
      await admin.from("email_suppressions").delete().in("email", createdSuppressions);
    }
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("blocks anon and supporter sessions via PostgREST across all C1.5 tables and denies writes", async () => {
    const anon = createAnonClient();
    const suppClient = createAuthClient({
      userId: supporterA.id,
      aal: "aal2",
      email: supporterA.email,
    });

    const tables = [
      "people",
      "rsvps",
      "supporter_tags",
      "person_tags",
      "saved_segments",
      "person_external_ids",
    ] as const;

    for (const table of tables) {
      const anonRes = await anon.from(table).select("*");
      expect(anonRes.error, `anon SELECT ${table} must error`).not.toBeNull();

      const suppRes = await suppClient.from(table).select("*").eq("org_id", orgAId);
      expect(suppRes.error, `supporter SELECT ${table} should return 0 rows cleanly`).toBeNull();
      expect(suppRes.data, `supporter must see 0 rows on ${table}`).toEqual([]);
    }

    const writeTag = await suppClient.from("supporter_tags").insert({
      org_id: orgAId,
      name: "Hack",
      slug: "hack",
      color: "#5B3E8C",
    });
    expect(writeTag.error).not.toBeNull();

    const writeSeg = await suppClient.from("saved_segments").insert({
      org_id: orgAId,
      name: "Hack Seg",
      description: "",
      filter_spec: {},
      requires_financial_access: false,
    });
    expect(writeSeg.error).not.toBeNull();

    const writeExt = await suppClient.from("person_external_ids").insert({
      org_id: orgAId,
      person_id: supporterAPersonId,
      system: "van",
      external_id: "999",
    });
    expect(writeExt.error).not.toBeNull();
  });

  it("enforces finance-isolated person_external_ids RLS, RPC guards, and uniqueness", async () => {
    // Seed van + action_network (organizer) and actblue + ngp (admin aal2)
    const vanRes = await admin.rpc("upsert_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_person_id: supporterAPersonId,
      p_system: "van",
      p_external_id: "VAN-1001",
    });
    expect(vanRes.error).toBeNull();

    const anRes = await admin.rpc("upsert_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_person_id: supporterAPersonId,
      p_system: "action_network",
      p_external_id: "AN-1001",
    });
    expect(anRes.error).toBeNull();

    // Organizer and can_call_time aal1 denied on actblue & ngp
    for (const [uid, aal] of [
      [organizerA.id, "aal1"],
      [organizerA.id, "aal2"],
      [callTimeA.id, "aal1"],
    ] as const) {
      for (const sys of ["actblue", "ngp"] as const) {
        const deny = await admin.rpc("upsert_person_external_id", {
          p_org_id: orgAId,
          p_actor_user_id: uid,
          p_actor_aal: aal,
          p_person_id: supporterAPersonId,
          p_system: sys,
          p_external_id: `${sys.toUpperCase()}-1`,
        });
        expect(deny.error?.code, `${sys} must deny ${uid} (${aal})`).toBe("42501");
      }
    }

    // can_call_time aal2 and admin aal2 succeed
    const abRes = await admin.rpc("upsert_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_person_id: supporterAPersonId,
      p_system: "actblue",
      p_external_id: "AB-9001",
    });
    expect(abRes.error).toBeNull();

    const ngpRes = await admin.rpc("upsert_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_person_id: supporterAPersonId,
      p_system: "ngp",
      p_external_id: "NGP-9001",
    });
    expect(ngpRes.error).toBeNull();

    // Duplicate (org_id, system, external_id) on another person -> 23505
    const dupPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Dup",
      lastName: "Ext",
    });
    const dupExt = await admin.rpc("upsert_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_person_id: dupPersonId,
      p_system: "van",
      p_external_id: "VAN-1001",
    });
    expect(dupExt.error?.code).toBe("23505");

    // RLS read isolation: organizer & ct aal1 see only van/action_network; ct aal2 & admin aal2 see all 4
    const orgClient = createAuthClient({ userId: organizerA.id, aal: "aal1" });
    const ctAal1Client = createAuthClient({ userId: callTimeA.id, aal: "aal1" });
    const ctAal2Client = createAuthClient({ userId: callTimeA.id, aal: "aal2" });
    const admAal2Client = createAuthClient({ userId: adminA.id, aal: "aal2" });

    for (const c of [orgClient, ctAal1Client]) {
      const rows = await c
        .from("person_external_ids")
        .select("system")
        .eq("person_id", supporterAPersonId);
      expect(rows.error).toBeNull();
      expect(rows.data?.map((r) => r.system).sort()).toEqual(["action_network", "van"]);
    }

    for (const c of [ctAal2Client, admAal2Client]) {
      const rows = await c
        .from("person_external_ids")
        .select("system")
        .eq("person_id", supporterAPersonId);
      expect(rows.error).toBeNull();
      expect(rows.data?.map((r) => r.system).sort()).toEqual([
        "actblue",
        "action_network",
        "ngp",
        "van",
      ]);
    }

    // Delete actblue denied for organizer/ct aal1, allowed for ct aal2
    const delDeny = await admin.rpc("delete_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal1",
      p_person_id: supporterAPersonId,
      p_system: "actblue",
    });
    expect(delDeny.error?.code).toBe("42501");

    const delOk = await admin.rpc("delete_person_external_id", {
      p_org_id: orgAId,
      p_actor_user_id: callTimeA.id,
      p_actor_aal: "aal2",
      p_person_id: supporterAPersonId,
      p_system: "actblue",
    });
    expect(delOk.error).toBeNull();
  });

  it("enforces saved_segments financial consistency, RLS, validation, fail-closed filters, tag_in_use, and concurrent caps", async () => {
    const segOrgId = await createTestOrg("c15-seg");
    const otherOrgId = await createTestOrg("c15-seg-other");
    const segAdmin = await createTestUser("c15-sadm");
    const segOrg = await createTestUser("c15-sorg");

    await admin.from("memberships").insert([
      { org_id: segOrgId, user_id: segAdmin.id, role: "admin", can_call_time: false },
      { org_id: segOrgId, user_id: segOrg.id, role: "organizer", can_call_time: false },
    ]);

    const personInSeg = await insertPerson({
      orgId: segOrgId,
      firstName: "Tina",
      lastName: "Tagged",
    });
    const personInOther = await insertPerson({
      orgId: otherOrgId,
      firstName: "Otis",
      lastName: "Other",
    });

    // CHECK constraint blocks mismatched requires_financial_access
    await expect(
      withPgClient((pg) =>
        pg.query(
          `INSERT INTO public.saved_segments (org_id, name, description, filter_spec, requires_financial_access)
           VALUES ($1, 'Tampered', '', '{"activity_type":"donation_pledge"}'::jsonb, false)`,
          [segOrgId],
        ),
      ),
    ).rejects.toThrow(/saved_segments_financial_consistency_check/);

    // Invalid keys / all_including_dnc rejected with 22023
    const badKey = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_name: "Bad Key",
      p_description: "",
      p_filter_spec: { unknown_key: true },
    });
    expect(badKey.error?.code).toBe("22023");

    const badDncChannel = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_name: "Bad DNC Channel",
      p_description: "",
      p_filter_spec: { contactable_channel: "all_including_dnc" },
    });
    expect(badDncChannel.error?.code).toBe("22023");

    // Non-financial organizer cannot create donation_pledge segment
    const finDeny = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_name: "Donors",
      p_description: "",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    expect(finDeny.error?.code).toBe("42501");

    // Admin aal2 creates financial segment -> requires_financial_access derived true in SQL
    const finSeg = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segAdmin.id,
      p_actor_aal: "aal2",
      p_name: "Pledged Donors",
      p_description: "Financial",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    expect(finSeg.error).toBeNull();
    expect(finSeg.data?.requires_financial_access).toBe(true);

    // Case-insensitive unique name index blocks duplicate
    const dupSegName = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segAdmin.id,
      p_actor_aal: "aal2",
      p_name: "pledged donors",
      p_description: "",
      p_filter_spec: {},
    });
    expect(dupSegName.error?.code).toBe("23505");

    // Organizer cannot see financial segment via RLS OR list_saved_segments_with_counts
    const orgClient = createAuthClient({ userId: segOrg.id, aal: "aal1" });
    const rlsSegs = await orgClient.from("saved_segments").select("id").eq("org_id", segOrgId);
    expect(rlsSegs.error).toBeNull();
    expect(rlsSegs.data).toEqual([]);

    const orgListSegs = await admin.rpc("list_saved_segments_with_counts", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
    });
    expect(orgListSegs.error).toBeNull();
    expect(orgListSegs.data).toEqual([]);

    // Non-financial organizer cannot update/delete financial segment
    const updFinDeny = await admin.rpc("update_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_segment_id: finSeg.data!.id,
      p_name: "Hijack",
      p_description: "",
      p_filter_spec: {},
    });
    expect(updFinDeny.error?.code).toBe("42501");

    const delFinDeny = await admin.rpc("delete_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_segment_id: finSeg.data!.id,
    });
    expect(delFinDeny.error?.code).toBe("42501");

    // Create tag, assign to person, reference in saved_segment -> delete_supporter_tag blocked (23503)
    const tag1 = await admin.rpc("create_supporter_tag", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_name: "Captain",
      p_slug: "captain",
      p_color: "#5B3E8C",
    });
    expect(tag1.error).toBeNull();

    const setRes = await admin.rpc("set_person_tags", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_person_id: personInSeg,
      p_tag_ids: [tag1.data!.id],
    });
    expect(setRes.error).toBeNull();

    const tagSeg = await admin.rpc("create_saved_segment", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_name: "Captains",
      p_description: "",
      p_filter_spec: { tag_ids: [tag1.data!.id] },
    });
    expect(tagSeg.error).toBeNull();

    const delInUse = await admin.rpc("delete_supporter_tag", {
      p_org_id: segOrgId,
      p_actor_user_id: segAdmin.id,
      p_actor_aal: "aal2",
      p_tag_id: tag1.data!.id,
    });
    expect(delInUse.error?.code).toBe("23503");
    expect(delInUse.error?.message).toContain("tag_in_use");

    // Missing or cross-org tag_id or owner_person_id fails closed (0 rows)
    const missingTagList = await admin.rpc("list_org_supporters", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_filter_spec: { tag_ids: [randomUUID()] },
    });
    expect(missingTagList.error).toBeNull();
    expect(missingTagList.data).toEqual([]);

    const crossOwnerList = await admin.rpc("list_org_supporters", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_filter_spec: { owner_person_id: personInOther },
    });
    expect(crossOwnerList.error).toBeNull();
    expect(crossOwnerList.data).toEqual([]);

    // Cap enforcement: 50 tags/org (fill to 49, then fire 3 concurrent creates -> exactly 1 succeeds)
    const tagSeedRows = Array.from({ length: 48 }, (_, i) => ({
      org_id: segOrgId,
      name: `Tag ${i + 2}`,
      slug: `tag-${i + 2}`,
      color: "#5B3E8C",
    }));
    const { error: tagSeedErr } = await admin.from("supporter_tags").insert(tagSeedRows);
    if (tagSeedErr) throw tagSeedErr;

    const concurrentTags = await Promise.all(
      [1, 2, 3].map((n) =>
        admin.rpc("create_supporter_tag", {
          p_org_id: segOrgId,
          p_actor_user_id: segOrg.id,
          p_actor_aal: "aal1",
          p_name: `Race Tag ${n}`,
          p_slug: `race-tag-${n}`,
          p_color: "#5B3E8C",
        }),
      ),
    );
    const tagOk = concurrentTags.filter((r) => r.error === null);
    const tagCapErr = concurrentTags.filter((r) => r.error?.code === "23514");
    expect(tagOk).toHaveLength(1);
    expect(tagCapErr).toHaveLength(2);

    // 20 tags/person cap
    const { data: someTags } = await admin
      .from("supporter_tags")
      .select("id")
      .eq("org_id", segOrgId)
      .limit(21);
    const tooManyPersonTags = await admin.rpc("set_person_tags", {
      p_org_id: segOrgId,
      p_actor_user_id: segOrg.id,
      p_actor_aal: "aal1",
      p_person_id: personInSeg,
      p_tag_ids: someTags!.map((t) => t.id),
    });
    expect(tooManyPersonTags.error?.code).toBe("23514");

    // 50 segments/org cap (currently 2 exist -> insert 47 -> fire 3 concurrent creates -> 1 succeeds)
    const segSeedRows = Array.from({ length: 47 }, (_, i) => ({
      org_id: segOrgId,
      name: `Seg ${i + 1}`,
      description: "",
      filter_spec: {},
      requires_financial_access: false,
    }));
    const { error: segSeedErr } = await admin.from("saved_segments").insert(segSeedRows);
    if (segSeedErr) throw segSeedErr;

    const concurrentSegs = await Promise.all(
      [1, 2, 3].map((n) =>
        admin.rpc("create_saved_segment", {
          p_org_id: segOrgId,
          p_actor_user_id: segOrg.id,
          p_actor_aal: "aal1",
          p_name: `Race Seg ${n}`,
          p_description: "",
          p_filter_spec: {},
        }),
      ),
    );
    const segOk = concurrentSegs.filter((r) => r.error === null);
    const segCapErr = concurrentSegs.filter((r) => r.error?.code === "23514");
    expect(segOk).toHaveLength(1);
    expect(segCapErr).toHaveLength(2);
  });

  it("hardens public RSVP attribution (first-touch only, self-referral nulled, oversized/ctrl UTMs succeed)", async () => {
    const referrerId = await insertPerson({
      orgId: orgAId,
      firstName: "Ref",
      lastName: "Leader",
      referralCode: "reflead001",
    });

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "Attribution Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    const { data: sh1 } = await admin
      .from("shifts")
      .insert({
        org_id: orgAId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 2 * 86400_000 + 3600_000).toISOString(),
        capacity: 20,
      })
      .select("id")
      .single();
    const { data: sh2 } = await admin
      .from("shifts")
      .insert({
        org_id: orgAId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 3 * 86400_000 + 3600_000).toISOString(),
        capacity: 20,
      })
      .select("id")
      .single();

    // 1. New person with referral + oversized/control-char UTMs succeeds & saves truncated first-touch
    const volId = randomUUID();
    const tok1 = randomUUID();
    const volEmail = `attr-${randomUUID().slice(0, 8)}@example.com`;
    const rsvp1 = await admin.rpc("create_or_update_rsvp", {
      p_org_id: orgAId,
      p_event_id: ev!.id,
      p_person_id: volId,
      p_unsub_hash: unsubHash(volId),
      p_unsub_key_ver: 1,
      p_manage_token_id: tok1,
      p_manage_hash: manageHash(tok1),
      p_manage_key_ver: 1,
      p_person_input: {
        first_name: "Alice",
        last_name: "Attr",
        email: volEmail,
        source_code: "flyer\u0007\t-" + "x".repeat(100),
        utm_source: "ig\n\r" + "y".repeat(200),
        utm_medium: "social",
        utm_campaign: "spring",
        referral_code: "REFLEAD001",
      },
      p_shift_ids: [sh1!.id],
    });
    expect(rsvp1.error).toBeNull();
    expect(rsvp1.data?.[0]?.outcome).toBe("ok");

    const { data: pAfter1 } = await admin
      .from("people")
      .select("source_code, utm_source, referrer_person_id")
      .eq("id", volId)
      .single();
    expect(pAfter1?.source_code?.length).toBe(64);
    expect(pAfter1?.source_code).not.toContain("\u0007");
    expect(pAfter1?.source_code).not.toContain("\t");
    expect(pAfter1?.utm_source?.length).toBe(100);
    expect(pAfter1?.utm_source).not.toContain("\n");
    expect(pAfter1?.utm_source).not.toContain("\r");
    expect(pAfter1?.referrer_person_id).toBe(referrerId);

    // 2. Same existing person RSVPs to sh2 with different source/unknown referral_code:
    //    people attribution is NOT poisoned; new rsvps row stores sh2 attribution.
    const tok2 = randomUUID();
    const rsvp2 = await admin.rpc("create_or_update_rsvp", {
      p_org_id: orgAId,
      p_event_id: ev!.id,
      p_person_id: randomUUID(),
      p_unsub_hash: unsubHash(randomUUID()),
      p_unsub_key_ver: 1,
      p_manage_token_id: tok2,
      p_manage_hash: manageHash(tok2),
      p_manage_key_ver: 1,
      p_person_input: {
        first_name: "Alice",
        last_name: "Attr",
        email: volEmail,
        source_code: "second-touch",
        referral_code: "doesnotexist99",
      },
      p_shift_ids: [sh2!.id],
    });
    expect(rsvp2.error).toBeNull();

    const { data: pAfter2 } = await admin
      .from("people")
      .select("source_code, referrer_person_id")
      .eq("id", volId)
      .single();
    expect(pAfter2?.source_code).toBe(pAfter1?.source_code);
    expect(pAfter2?.referrer_person_id).toBe(referrerId);

    const { data: rsvpRow2 } = await admin
      .from("rsvps")
      .select("source_code, referrer_person_id")
      .eq("shift_id", sh2!.id)
      .eq("person_id", volId)
      .single();
    expect(rsvpRow2?.source_code).toBe("second-touch");
    expect(rsvpRow2?.referrer_person_id).toBeNull();

    // 3. Self-referral is silently nulled
    const refEmail = (
      await admin.from("people").select("email").eq("id", referrerId).single()
    ).data!.email;
    const tok3 = randomUUID();
    const selfRes = await admin.rpc("create_or_update_rsvp", {
      p_org_id: orgAId,
      p_event_id: ev!.id,
      p_person_id: randomUUID(),
      p_unsub_hash: unsubHash(randomUUID()),
      p_unsub_key_ver: 1,
      p_manage_token_id: tok3,
      p_manage_hash: manageHash(tok3),
      p_manage_key_ver: 1,
      p_person_input: {
        first_name: "Ref",
        last_name: "Leader",
        email: refEmail,
        referral_code: "reflead001",
      },
      p_shift_ids: [sh1!.id],
    });
    expect(selfRes.error).toBeNull();

    const { data: selfRsvp } = await admin
      .from("rsvps")
      .select("referrer_person_id")
      .eq("shift_id", sh1!.id)
      .eq("person_id", referrerId)
      .single();
    expect(selfRsvp?.referrer_person_id).toBeNull();
  });

  it("enforces contactability flags across reminders, follow-ups, DNC clear RBAC, bad_phone reset, and lapsed counts", async () => {
    const cOrgId = await createTestOrg("c15-cont");
    await admin.from("org_private_settings").insert({
      org_id: cOrgId,
      contact_email: "ops@example.com",
      post_shift_followups_enabled: true,
    });
    const cAdmin = await createTestUser("c15-cadm");
    const cOrg = await createTestUser("c15-corg");
    await admin.from("memberships").insert([
      { org_id: cOrgId, user_id: cAdmin.id, role: "admin", can_call_time: false },
      { org_id: cOrgId, user_id: cOrg.id, role: "organizer", can_call_time: false },
    ]);

    const sixtyDaysAgoTs = `${addDaysIso(await getOrgToday(cOrgId), -60)}T16:00:00Z`;
    const dncId = await insertPerson({
      orgId: cOrgId,
      firstName: "Dana",
      lastName: "DNC",
      doNotContact: true,
      createdAt: sixtyDaysAgoTs,
    });
    const badEmailId = await insertPerson({
      orgId: cOrgId,
      firstName: "Ben",
      lastName: "BadEmail",
      badEmail: true,
      createdAt: sixtyDaysAgoTs,
    });
    const optedOutId = await insertPerson({
      orgId: cOrgId,
      firstName: "Otto",
      lastName: "OptOut",
      remindersOptOut: true,
      createdAt: sixtyDaysAgoTs,
    });
    const okEmail = `ok-c15-${randomUUID().slice(0, 6)}@example.com`;
    const okId = await insertPerson({
      orgId: cOrgId,
      firstName: "Good",
      lastName: "Email",
      email: okEmail,
      phone: "+15551110000",
      badPhone: true,
      createdAt: sixtyDaysAgoTs,
    });
    // Add live email_suppression check row for another person
    const suppEmail = `supp-c15-${randomUUID().slice(0, 6)}@example.com`;
    createdSuppressions.push(suppEmail);
    await admin.from("email_suppressions").insert({
      email: suppEmail,
      reason: "hard_bounce",
    });
    const suppPersonId = await insertPerson({
      orgId: cOrgId,
      firstName: "Sup",
      lastName: "Pressed",
      email: suppEmail,
      createdAt: sixtyDaysAgoTs,
    });

    // Organizer can set do_not_contact = true, cannot clear true -> false
    const setDnc = await admin.rpc("update_supporter_person", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal1",
      p_person_id: okId,
      p_first_name: "Good",
      p_last_name: "Email",
      p_phone: "+15551110000",
      p_notes: "",
      p_do_not_contact: true,
    });
    expect(setDnc.error).toBeNull();
    expect(setDnc.data?.do_not_contact).toBe(true);
    expect(setDnc.data?.do_not_contact_at).not.toBeNull();

    const clearDeny = await admin.rpc("update_supporter_person", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal2",
      p_person_id: okId,
      p_first_name: "Good",
      p_last_name: "Email",
      p_phone: "+15551110000",
      p_notes: "",
      p_do_not_contact: false,
    });
    expect(clearDeny.error?.code).toBe("42501");

    // Admin (aal2) clears do_not_contact AND updates phone -> resets bad_phone = false + writes audit log
    const clearOk = await admin.rpc("update_supporter_person", {
      p_org_id: cOrgId,
      p_actor_user_id: cAdmin.id,
      p_actor_aal: "aal2",
      p_person_id: okId,
      p_first_name: "Good",
      p_last_name: "Email",
      p_phone: "+15552229999",
      p_notes: "",
      p_do_not_contact: false,
    });
    expect(clearOk.error).toBeNull();
    expect(clearOk.data?.do_not_contact).toBe(false);
    expect(clearOk.data?.do_not_contact_at).toBeNull();
    expect(clearOk.data?.bad_phone).toBe(false);

    const { data: cLogs } = await admin
      .from("audit_log")
      .select("action")
      .eq("org_id", cOrgId)
      .eq("target_id", okId)
      .eq("action", "supporter.contactability_updated");
    expect((cLogs ?? []).length).toBeGreaterThanOrEqual(2);

    // DNC excluded from lapsed count/list unless p_include_dnc = true; reminders_opt_out stays in lapsed
    const sum = await admin.rpc("get_org_supporter_summary", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal1",
      p_lapsed_days: 30,
    });
    expect(sum.data?.[0]?.lapsed_count).toBe(4); // badEmail, optedOut, ok, suppPerson (excludes dnc)

    const lapsedNoDnc = await admin.rpc("list_org_supporters", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal1",
      p_type: "lapsed",
      p_include_dnc: false,
    });
    expect(lapsedNoDnc.data?.map((r) => r.person_id)).not.toContain(dncId);
    expect(lapsedNoDnc.data?.map((r) => r.person_id)).toContain(optedOutId);

    const lapsedWithDnc = await admin.rpc("list_org_supporters", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal1",
      p_type: "lapsed",
      p_include_dnc: true,
    });
    expect(lapsedWithDnc.data?.map((r) => r.person_id)).toContain(dncId);

    // Email contactability filter excludes live email_suppressions, reminders_opt_out, bad_email, do_not_contact
    const emailContactable = await admin.rpc("list_org_supporters", {
      p_org_id: cOrgId,
      p_actor_user_id: cOrg.id,
      p_actor_aal: "aal1",
      p_filter_spec: { contactable_channel: "email" },
    });
    expect(emailContactable.data?.map((r) => r.person_id)).toEqual([okId]);
    expect(emailContactable.data?.map((r) => r.person_id)).not.toContain(suppPersonId);

    // Reminders & follow-ups exclude do_not_contact and bad_email while RSVP still enqueues email_outbox
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: cOrgId,
        title: "Contactability Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    const { data: remShift } = await admin
      .from("shifts")
      .insert({
        org_id: cOrgId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() + 23 * 3600_000).toISOString(),
        ends_at: new Date(Date.now() + 25 * 3600_000).toISOString(),
        capacity: 20,
      })
      .select("id")
      .single();
    const { data: fuShift } = await admin
      .from("shifts")
      .insert({
        org_id: cOrgId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() - 8 * 3600_000).toISOString(),
        ends_at: new Date(Date.now() - 6 * 3600_000).toISOString(),
        capacity: 20,
      })
      .select("id")
      .single();

    // Transactional RSVP for DNC person still enqueues email_outbox
    const dncEmail = (
      await admin.from("people").select("email").eq("id", dncId).single()
    ).data!.email;
    const tokDnc = randomUUID();
    const dncRsvp = await admin.rpc("create_or_update_rsvp", {
      p_org_id: cOrgId,
      p_event_id: ev!.id,
      p_person_id: randomUUID(),
      p_unsub_hash: unsubHash(randomUUID()),
      p_unsub_key_ver: 1,
      p_manage_token_id: tokDnc,
      p_manage_hash: manageHash(tokDnc),
      p_manage_key_ver: 1,
      p_person_input: { first_name: "Dana", last_name: "DNC", email: dncEmail },
      p_shift_ids: [remShift!.id],
    });
    expect(dncRsvp.error).toBeNull();
    expect(dncRsvp.data?.[0]?.outbox_id).not.toBeNull();

    // Add confirmed reminder RSVPs for badEmail + ok + settled attended past RSVPs for followups
    const settledTs = new Date(Date.now() - 45 * 60_000).toISOString();
    const { data: rsvpRows } = await admin
      .from("rsvps")
      .insert([
        { org_id: cOrgId, event_id: ev!.id, shift_id: remShift!.id, person_id: badEmailId, status: "confirmed", updated_at: settledTs },
        { org_id: cOrgId, event_id: ev!.id, shift_id: remShift!.id, person_id: okId, status: "confirmed", updated_at: settledTs },
        { org_id: cOrgId, event_id: ev!.id, shift_id: fuShift!.id, person_id: dncId, status: "attended", updated_at: settledTs },
        { org_id: cOrgId, event_id: ev!.id, shift_id: fuShift!.id, person_id: badEmailId, status: "attended", updated_at: settledTs },
        { org_id: cOrgId, event_id: ev!.id, shift_id: fuShift!.id, person_id: okId, status: "attended", updated_at: settledTs },
      ])
      .select("id, person_id, shift_id");

    const claimedRem = await admin.rpc("claim_due_reminders", { p_batch_size: 100 });
    const remRsvpIds = new Set(
      (claimedRem.data ?? []).map((r) => r.rsvp_id),
    );
    const okRemRsvp = rsvpRows!.find((r) => r.person_id === okId && r.shift_id === remShift!.id)!;
    const badRemRsvp = rsvpRows!.find((r) => r.person_id === badEmailId && r.shift_id === remShift!.id)!;
    expect(remRsvpIds.has(okRemRsvp.id)).toBe(true);
    expect(remRsvpIds.has(badRemRsvp.id)).toBe(false);

    const { data: dncRemRow } = await admin
      .from("rsvps")
      .select("id")
      .eq("shift_id", remShift!.id)
      .eq("person_id", dncId)
      .single();
    expect(remRsvpIds.has(dncRemRow!.id)).toBe(false);

    const claimedFu = await admin.rpc("claim_due_followups", { p_batch_size: 100 });
    const fuPersonIds = new Set((claimedFu.data ?? []).map((r) => r.person_id));
    expect(fuPersonIds.has(okId)).toBe(true);
    expect(fuPersonIds.has(dncId)).toBe(false);
    expect(fuPersonIds.has(badEmailId)).toBe(false);
  });

  it("enforces bidirectional fulfilled_on check, pledged vs fulfilled totals, show_rate 3+ minimum, and membership delete owner trigger", async () => {
    const mOrgId = await createTestOrg("c15-misc");
    const mToday = await getOrgToday(mOrgId);
    const mAdmin = await createTestUser("c15-madm");
    await admin.from("memberships").insert({
      org_id: mOrgId,
      user_id: mAdmin.id,
      role: "admin",
      can_call_time: false,
    });

    const pPlanned = await insertPerson({ orgId: mOrgId, firstName: "Plan", lastName: "Donor" });
    const pFulfilled = await insertPerson({ orgId: mOrgId, firstName: "Ful", lastName: "Donor" });
    const pRelLow = await insertPerson({ orgId: mOrgId, firstName: "Two", lastName: "Shifts" });
    const pRelHigh = await insertPerson({ orgId: mOrgId, firstName: "Four", lastName: "Shifts" });

    // Bidirectional fulfilled_on CHECK
    const plannedWithFul = await admin.rpc("create_supporter_activity", {
      p_org_id: mOrgId,
      p_actor_user_id: mAdmin.id,
      p_actor_aal: "aal2",
      p_person_id: pPlanned,
      p_activity_type: "donation_pledge",
      p_status: "planned",
      p_occurred_on: mToday,
      p_title: "Planned pledge",
      p_notes: "",
      p_amount_cents: 12000,
      p_visibility: "staff_only",
    });
    expect(plannedWithFul.error).toBeNull();
    expect(plannedWithFul.data?.fulfilled_on).toBeNull();

    await expect(
      withPgClient((pg) =>
        pg.query(
          `INSERT INTO public.supporter_activities
             (org_id, person_id, activity_type, status, occurred_on, fulfilled_on, title, amount_cents, visibility)
           VALUES ($1, $2, 'donation_pledge', 'planned', $3, $3, 'Bad', 1000, 'staff_only')`,
          [mOrgId, pPlanned, mToday],
        ),
      ),
    ).rejects.toThrow(/supporter_activities_fulfilled_on_check/);

    await expect(
      withPgClient((pg) =>
        pg.query(
          `INSERT INTO public.supporter_activities
             (org_id, person_id, activity_type, status, occurred_on, fulfilled_on, title, amount_cents, visibility)
           VALUES ($1, $2, 'donation_pledge', 'completed', $3, NULL, 'Missing fulfilled', 1000, 'staff_only')`,
          [mOrgId, pFulfilled, mToday],
        ),
      ),
    ).rejects.toThrow(/supporter_activities_fulfilled_on_check/);

    const fulRes = await admin.rpc("create_supporter_activity", {
      p_org_id: mOrgId,
      p_actor_user_id: mAdmin.id,
      p_actor_aal: "aal2",
      p_person_id: pFulfilled,
      p_activity_type: "donation_pledge",
      p_status: "completed",
      p_occurred_on: mToday,
      p_title: "Fulfilled pledge",
      p_notes: "",
      p_amount_cents: 35000,
      p_visibility: "staff_only",
      p_fulfilled_on: mToday,
    });
    expect(fulRes.error).toBeNull();
    expect(fulRes.data?.fulfilled_on).toBe(mToday);

    const sum = await admin.rpc("get_org_supporter_summary", {
      p_org_id: mOrgId,
      p_actor_user_id: mAdmin.id,
      p_actor_aal: "aal2",
      p_lapsed_days: 30,
    });
    expect(sum.data?.[0]).toMatchObject({
      pledged_donors: 1,
      fulfilled_donors: 1,
      pledged_total_cents: 12000,
      fulfilled_total_cents: 35000,
    });

    // Reliability show_rate (minimum 3 attended+no_show shifts)
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: mOrgId,
        title: "Reliability Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();

    const shifts = await Promise.all(
      [1, 2, 3, 4].map((d) =>
        admin
          .from("shifts")
          .insert({
            org_id: mOrgId,
            event_id: ev!.id,
            starts_at: new Date(Date.now() - d * 86400_000).toISOString(),
            ends_at: new Date(Date.now() - d * 86400_000 + 3600_000).toISOString(),
          })
          .select("id")
          .single(),
      ),
    );
    const shiftIds = shifts.map((s) => s.data!.id);

    await admin.from("rsvps").insert([
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[0]!, person_id: pRelLow, status: "attended" },
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[1]!, person_id: pRelLow, status: "attended" },
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[0]!, person_id: pRelHigh, status: "attended" },
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[1]!, person_id: pRelHigh, status: "attended" },
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[2]!, person_id: pRelHigh, status: "attended" },
      { org_id: mOrgId, event_id: ev!.id, shift_id: shiftIds[3]!, person_id: pRelHigh, status: "no_show" },
    ]);

    const showFiltered = await admin.rpc("list_org_supporters", {
      p_org_id: mOrgId,
      p_actor_user_id: mAdmin.id,
      p_actor_aal: "aal2",
      p_filter_spec: { min_show_rate: 0.7 },
    });
    expect(showFiltered.error).toBeNull();
    expect(showFiltered.data?.map((r) => r.person_id)).toEqual([pRelHigh]);
    expect(Number(showFiltered.data?.[0]?.show_rate)).toBe(0.75);
    expect(showFiltered.data?.[0]?.attended_count).toBe(3);
    expect(showFiltered.data?.[0]?.no_show_count).toBe(1);

    // Owner assignment + AFTER DELETE ON memberships trigger clears owner_person_id
    const assignRes = await admin.rpc("assign_supporter_owner_and_next_action", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_person_id: supporterAPersonId,
      p_owner_person_id: ownerPersonId,
      p_next_action_at: orgAToday,
      p_pipeline_stage: "leader",
    });
    expect(assignRes.error).toBeNull();
    expect(assignRes.data?.owner_person_id).toBe(ownerPersonId);
    expect(assignRes.data?.pipeline_stage).toBe("leader");

    await admin.from("memberships").delete().eq("id", ownerMembershipId);
    const { data: afterOwnerDel } = await admin
      .from("people")
      .select("owner_person_id")
      .eq("id", supporterAPersonId)
      .single();
    expect(afterOwnerDel?.owner_person_id).toBeNull();
  });
});
