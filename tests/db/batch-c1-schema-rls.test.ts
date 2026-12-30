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

describe("Batch C1 Stage C1-1: Schema, RLS & 9 Supporter CRM RPCs", () => {
  const admin = createAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  async function createTestUser(prefix: string): Promise<{
    id: string;
    email: string;
  }> {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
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
        ...(status === "suspended"
          ? { suspended_at: new Date().toISOString() }
          : {}),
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

  function addDaysIso(isoDate: string, days: number): string {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  }

  let orgId = "";
  let suspendedOrgId = "";
  let platformAdminUser!: { id: string; email: string };
  let orgAdminUser!: { id: string; email: string };
  let orgOrganizerUser!: { id: string; email: string };
  let orgCallTimeUser!: { id: string; email: string };
  let orgOrganizerMembershipId = "";
  let orgAdminMembershipId = "";
  let supporterUser!: { id: string; email: string };
  let conflictUser!: { id: string; email: string };
  let supporterPersonId = "";
  let pledgeActivityId = "";
  let yardSignActivityId = "";
  let visibleActivityId = "";
  let orgToday = "";

  beforeAll(async () => {
    orgId = await createTestOrg("c1-main");
    suspendedOrgId = await createTestOrg("c1-susp", "suspended");
    orgToday = await getOrgToday(orgId);

    platformAdminUser = await createTestUser("c1-plat");
    orgAdminUser = await createTestUser("c1-admin");
    orgOrganizerUser = await createTestUser("c1-org");
    orgCallTimeUser = await createTestUser("c1-ct");
    supporterUser = await createTestUser("c1-supp");
    conflictUser = await createTestUser("c1-conf");

    const { error: paErr } = await admin
      .from("platform_admins")
      .insert({ user_id: platformAdminUser.id });
    if (paErr) throw paErr;

    const { data: mRows, error: mErr } = await admin
      .from("memberships")
      .insert([
        {
          org_id: orgId,
          user_id: orgAdminUser.id,
          role: "admin",
          can_call_time: false,
        },
        {
          org_id: orgId,
          user_id: orgOrganizerUser.id,
          role: "organizer",
          can_call_time: false,
        },
        {
          org_id: orgId,
          user_id: orgCallTimeUser.id,
          role: "organizer",
          can_call_time: true,
        },
      ])
      .select("id, user_id, role");
    if (mErr || !mRows) throw mErr;

    orgAdminMembershipId = mRows.find((r) => r.user_id === orgAdminUser.id)!.id;
    orgOrganizerMembershipId = mRows.find(
      (r) => r.user_id === orgOrganizerUser.id,
    )!.id;

    // Create a supporter person in active org + matching email in suspended org.
    supporterPersonId = randomUUID();
    const { error: pErr } = await admin.from("people").insert([
      {
        id: supporterPersonId,
        org_id: orgId,
        first_name: "Sam",
        last_name: "Supporter",
        email: supporterUser.email.toLowerCase(),
        phone: "+15551234567",
        notes: "Internal confidential note",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(supporterPersonId),
      },
      {
        id: randomUUID(),
        org_id: suspendedOrgId,
        first_name: "Sam",
        last_name: "Supporter",
        email: supporterUser.email.toLowerCase(),
        phone: null,
        notes: "",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: deriveVersionedToken({
          purpose: "unsubscribe",
          rowId: randomUUID(),
          keyVersion: 1,
          secrets: TEST_TOKEN_SECRETS,
        }).tokenHash,
      },
    ]);
    if (pErr) throw pErr;

    // Create an event, shift, and RSVP for the supporter.
    const { data: ev, error: evErr } = await admin
      .from("events")
      .insert({
        org_id: orgId,
        title: "C1 Test Canvass",
        description: "Test",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "123 Main St",
        address_public: true,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    if (evErr || !ev) throw evErr;

    const startsAt = new Date(Date.now() + 2 * 86400_000).toISOString();
    const endsAt = new Date(Date.now() + 2 * 86400_000 + 7200_000).toISOString();
    const { data: sh, error: shErr } = await admin
      .from("shifts")
      .insert({
        org_id: orgId,
        event_id: ev.id,
        starts_at: startsAt,
        ends_at: endsAt,
        capacity: 10,
      })
      .select("id")
      .single();
    if (shErr || !sh) throw shErr;

    const { error: rErr } = await admin.from("rsvps").insert({
      org_id: orgId,
      event_id: ev.id,
      shift_id: sh.id,
      person_id: supporterPersonId,
      status: "confirmed",
    });
    if (rErr) throw rErr;

    // Seed activities: staff_only yard_sign, supporter_visible endorsement, donation_pledge.
    const { data: acts, error: actErr } = await admin
      .from("supporter_activities")
      .insert([
        {
          org_id: orgId,
          person_id: supporterPersonId,
          activity_type: "yard_sign",
          status: "completed",
          occurred_on: orgToday,
          fulfilled_on: null,
          title: "Front yard sign",
          notes: "Staff-only placement note",
          amount_cents: null,
          visibility: "staff_only",
          created_by: orgAdminUser.id,
        },
        {
          org_id: orgId,
          person_id: supporterPersonId,
          activity_type: "endorsement",
          status: "completed",
          occurred_on: orgToday,
          fulfilled_on: null,
          title: "Public endorsement",
          notes: "Private endorsement note",
          amount_cents: null,
          visibility: "supporter_visible",
          created_by: orgAdminUser.id,
        },
        {
          org_id: orgId,
          person_id: supporterPersonId,
          activity_type: "donation_pledge",
          status: "completed",
          occurred_on: orgToday,
          fulfilled_on: orgToday,
          title: "Call time pledge",
          notes: "Major donor note",
          amount_cents: 50000,
          visibility: "staff_only",
          created_by: orgAdminUser.id,
        },
      ])
      .select("id, activity_type");
    if (actErr || !acts) throw actErr;

    yardSignActivityId = acts.find((a) => a.activity_type === "yard_sign")!.id;
    visibleActivityId = acts.find((a) => a.activity_type === "endorsement")!.id;
    pledgeActivityId = acts.find(
      (a) => a.activity_type === "donation_pledge",
    )!.id;

    // Link supporterUser via link_verified_person_accounts.
    const { data: linkRes, error: linkErr } = await admin.rpc(
      "link_verified_person_accounts",
      {
        p_user_id: supporterUser.id,
        p_verified_email: supporterUser.email.toUpperCase(),
      },
    );
    if (linkErr) throw linkErr;
    expect(linkRes).toEqual([
      {
        org_id: orgId,
        person_id: supporterPersonId,
        status: "linked",
      },
    ]);
  });

  afterAll(async () => {
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("blocks anon and supporter sessions from reading/writing people, rsvps, supporter_activities, and person_accounts via PostgREST", async () => {
    const anon = createAnonClient();
    const suppAal1 = createAuthClient({
      userId: supporterUser.id,
      aal: "aal1",
      email: supporterUser.email,
    });
    const suppAal2 = createAuthClient({
      userId: supporterUser.id,
      aal: "aal2",
      email: supporterUser.email,
    });

    // anon denied / 0 rows on all private tables
    for (const table of [
      "people",
      "rsvps",
      "supporter_activities",
      "person_accounts",
    ] as const) {
      const res = await anon.from(table).select("*");
      expect(res.error, `anon SELECT ${table} must error`).not.toBeNull();
    }

    // supporter (aal1 and aal2) gets 0 rows on people, rsvps, supporter_activities
    // and permission denied on person_accounts
    for (const client of [suppAal1, suppAal2]) {
      for (const table of [
        "people",
        "rsvps",
        "supporter_activities",
      ] as const) {
        const res = await client.from(table).select("*").eq("org_id", orgId);
        expect(res.error, `supporter SELECT ${table}`).toBeNull();
        expect(res.data, `supporter must see 0 rows on ${table}`).toEqual([]);
      }

      const paRes = await client.from("person_accounts").select("*");
      expect(
        paRes.error,
        "supporter SELECT person_accounts must fail",
      ).not.toBeNull();

      // Write attempts rejected
      const insAct = await client.from("supporter_activities").insert({
        org_id: orgId,
        person_id: supporterPersonId,
        activity_type: "custom",
        status: "completed",
        occurred_on: orgToday,
        title: "Attempted hack",
        notes: "",
        visibility: "staff_only",
      });
      expect(insAct.error).not.toBeNull();

      const updPeople = await client
        .from("people")
        .update({ notes: "hacked" })
        .eq("id", supporterPersonId);
      expect(updPeople.error).not.toBeNull();

      const insPa = await client.from("person_accounts").insert({
        org_id: orgId,
        person_id: supporterPersonId,
        user_id: supporterUser.id,
      });
      expect(insPa.error).not.toBeNull();
    }
  });

  it("enforces staff RLS financial isolation and keeps person_accounts server-only even for platform_admin", async () => {
    const orgClient = createAuthClient({
      userId: orgOrganizerUser.id,
      aal: "aal1",
      email: orgOrganizerUser.email,
    });
    const ctAal1Client = createAuthClient({
      userId: orgCallTimeUser.id,
      aal: "aal1",
      email: orgCallTimeUser.email,
    });
    const ctAal2Client = createAuthClient({
      userId: orgCallTimeUser.id,
      aal: "aal2",
      email: orgCallTimeUser.email,
    });
    const adminAal1Client = createAuthClient({
      userId: orgAdminUser.id,
      aal: "aal1",
      email: orgAdminUser.email,
    });
    const adminAal2Client = createAuthClient({
      userId: orgAdminUser.id,
      aal: "aal2",
      email: orgAdminUser.email,
    });
    const platAal2Client = createAuthClient({
      userId: platformAdminUser.id,
      aal: "aal2",
      email: platformAdminUser.email,
    });

    const orgRes = await orgClient
      .from("supporter_activities")
      .select("id, activity_type")
      .eq("org_id", orgId);
    expect(orgRes.error).toBeNull();
    expect(orgRes.data?.map((r) => r.id).sort()).toEqual(
      [visibleActivityId, yardSignActivityId].sort(),
    );

    const ctAal1Res = await ctAal1Client
      .from("supporter_activities")
      .select("id, activity_type")
      .eq("org_id", orgId);
    expect(ctAal1Res.error).toBeNull();
    expect(ctAal1Res.data?.map((r) => r.id).sort()).toEqual(
      [visibleActivityId, yardSignActivityId].sort(),
    );

    const ctAal2Res = await ctAal2Client
      .from("supporter_activities")
      .select("id, activity_type")
      .eq("org_id", orgId);
    expect(ctAal2Res.error).toBeNull();
    expect(ctAal2Res.data?.map((r) => r.id).sort()).toEqual(
      [pledgeActivityId, visibleActivityId, yardSignActivityId].sort(),
    );

    const adminAal1Res = await adminAal1Client
      .from("supporter_activities")
      .select("id")
      .eq("org_id", orgId);
    expect(adminAal1Res.error).toBeNull();
    expect(adminAal1Res.data).toEqual([]);

    for (const c of [adminAal2Client, platAal2Client]) {
      const res = await c
        .from("supporter_activities")
        .select("id")
        .eq("org_id", orgId);
      expect(res.error).toBeNull();
      expect(res.data?.map((r) => r.id).sort()).toEqual(
        [pledgeActivityId, visibleActivityId, yardSignActivityId].sort(),
      );

      const paRes = await c.from("person_accounts").select("*");
      expect(paRes.error).not.toBeNull();
    }

    // Check constraint prevents can_call_time on admin memberships
    await expect(
      withPgClient((pg) =>
        pg.query(
          `UPDATE public.memberships SET can_call_time = true WHERE id = $1`,
          [orgAdminMembershipId],
        ),
      ),
    ).rejects.toThrow(/memberships_call_time_role_check/);
  });

  it("enforces create/update/delete supporter & activity RPCs including stored+new type checks, immutability, and future date guard", async () => {
    const newPersonId = randomUUID();
    const newPersonEmail = `crm-${randomUUID().slice(0, 8)}@example.com`;

    // Suspended org rejected
    const suspCreate = await admin.rpc("create_supporter_person", {
      p_org_id: suspendedOrgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_person_id: newPersonId,
      p_first_name: "Casey",
      p_last_name: "Voter",
      p_email: newPersonEmail,
      p_phone: null as unknown as string,
      p_notes: "",
      p_unsub_hash: unsubHash(newPersonId),
      p_unsub_key_ver: 1,
    });
    expect(suspCreate.error?.code).toBe("42501");

    // admin (aal1) & platform_admin (aal2 without membership) rejected
    const aal1Create = await admin.rpc("create_supporter_person", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_first_name: "Casey",
      p_last_name: "Voter",
      p_email: newPersonEmail,
      p_phone: null as unknown as string,
      p_notes: "",
      p_unsub_hash: unsubHash(newPersonId),
      p_unsub_key_ver: 1,
    });
    expect(aal1Create.error?.code).toBe("42501");

    const platCreate = await admin.rpc("create_supporter_person", {
      p_org_id: orgId,
      p_actor_user_id: platformAdminUser.id,
      p_actor_aal: "aal2",
      p_person_id: newPersonId,
      p_first_name: "Casey",
      p_last_name: "Voter",
      p_email: newPersonEmail,
      p_phone: null as unknown as string,
      p_notes: "",
      p_unsub_hash: unsubHash(newPersonId),
      p_unsub_key_ver: 1,
    });
    expect(platCreate.error?.code).toBe("42501");

    // organizer (aal1) succeeds
    const created = await admin.rpc("create_supporter_person", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_first_name: "Casey",
      p_last_name: "Voter",
      p_email: newPersonEmail.toUpperCase(),
      p_phone: "+15559990000",
      p_notes: "Initial note",
      p_unsub_hash: unsubHash(newPersonId),
      p_unsub_key_ver: 1,
    });
    expect(created.error).toBeNull();
    expect(created.data?.email).toBe(newPersonEmail.toLowerCase());

    // Duplicate case-insensitive email raises 23505
    const dupId = randomUUID();
    const dupRes = await admin.rpc("create_supporter_person", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_person_id: dupId,
      p_first_name: "Dup",
      p_last_name: "Voter",
      p_email: newPersonEmail.toUpperCase(),
      p_phone: null as unknown as string,
      p_notes: "",
      p_unsub_hash: unsubHash(dupId),
      p_unsub_key_ver: 1,
    });
    expect(dupRes.error?.code).toBe("23505");

    // update_supporter_person touches updated_at
    const beforeUpdatedAt = created.data!.updated_at;
    await new Promise((r) => setTimeout(r, 20));
    const updRes = await admin.rpc("update_supporter_person", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_first_name: "Casey",
      p_last_name: "Updated",
      p_phone: "+15559990001",
      p_notes: "Updated note",
    });
    expect(updRes.error).toBeNull();
    expect(updRes.data?.last_name).toBe("Updated");
    expect(new Date(updRes.data!.updated_at).getTime()).toBeGreaterThanOrEqual(
      new Date(beforeUpdatedAt).getTime(),
    );

    // Non-financial organizer and aal1 call-time organizer cannot create donation_pledge
    for (const [uid, aal] of [
      [orgOrganizerUser.id, "aal1"],
      [orgOrganizerUser.id, "aal2"],
      [orgCallTimeUser.id, "aal1"],
    ] as const) {
      const denyPledge = await admin.rpc("create_supporter_activity", {
        p_org_id: orgId,
        p_actor_user_id: uid,
        p_actor_aal: aal,
        p_person_id: newPersonId,
        p_activity_type: "donation_pledge",
        p_status: "planned",
        p_occurred_on: orgToday,
        p_title: "Denied pledge",
        p_notes: "",
        p_amount_cents: 10000,
      });
      expect(denyPledge.error?.code).toBe("42501");
    }

    // Completed activity with future occurred_on rejected; planned future succeeds
    const tomorrow = addDaysIso(orgToday, 1);
    const futureCompleted = await admin.rpc("create_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_activity_type: "yard_sign",
      p_status: "completed",
      p_occurred_on: tomorrow,
      p_title: "Future sign",
      p_notes: "",
      p_amount_cents: null as unknown as number,
    });
    expect(futureCompleted.error?.code).toBe("23514");

    const futurePlanned = await admin.rpc("create_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_activity_type: "house_party",
      p_status: "planned",
      p_occurred_on: tomorrow,
      p_title: "Planned house party",
      p_notes: "",
      p_amount_cents: null as unknown as number,
    });
    expect(futurePlanned.error).toBeNull();
    expect(futurePlanned.data?.visibility).toBe("staff_only");

    // Non-pledge with amount_cents rejected; pledge without amount_cents rejected
    const badAmount1 = await admin.rpc("create_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_person_id: newPersonId,
      p_activity_type: "custom",
      p_status: "completed",
      p_occurred_on: orgToday,
      p_title: "Custom with amount",
      p_notes: "",
      p_amount_cents: 500,
    });
    expect(badAmount1.error?.code).toBe("23514");

    const badAmount2 = await admin.rpc("create_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_person_id: newPersonId,
      p_activity_type: "donation_pledge",
      p_status: "planned",
      p_occurred_on: orgToday,
      p_title: "Pledge missing amount",
      p_notes: "",
      p_amount_cents: null as unknown as number,
    });
    expect(badAmount2.error?.code).toBe("23514");

    // Organizer with can_call_time + aal2 CAN create donation_pledge
    const ctPledge = await admin.rpc("create_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgCallTimeUser.id,
      p_actor_aal: "aal2",
      p_person_id: newPersonId,
      p_activity_type: "donation_pledge",
      p_status: "completed",
      p_occurred_on: orgToday,
      p_title: "CT Pledge",
      p_notes: "Notes",
      p_amount_cents: 25000,
    });
    expect(ctPledge.error).toBeNull();

    // update_supporter_activity: stored + new type enforcement
    const editStoredPledge = await admin.rpc("update_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgCallTimeUser.id,
      p_actor_aal: "aal1",
      p_activity_id: ctPledge.data!.id,
      p_person_id: newPersonId,
      p_status: "cancelled",
      p_occurred_on: orgToday,
      p_title: "Tampered",
      p_notes: "",
      p_amount_cents: 100,
      p_visibility: "staff_only",
    });
    expect(editStoredPledge.error?.code).toBe("42501");

    const swapToPledge = await admin.rpc("update_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal1",
      p_activity_id: futurePlanned.data!.id,
      p_person_id: newPersonId,
      p_status: "planned",
      p_occurred_on: tomorrow,
      p_title: "Swap attempt",
      p_notes: "",
      p_amount_cents: 5000,
      p_visibility: "staff_only",
      p_activity_type: "donation_pledge",
    });
    expect(swapToPledge.error?.code).toBe("42501");

    const adminSwap = await admin.rpc("update_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_activity_id: futurePlanned.data!.id,
      p_person_id: newPersonId,
      p_status: "planned",
      p_occurred_on: tomorrow,
      p_title: "Admin swap attempt",
      p_notes: "",
      p_amount_cents: 5000,
      p_visibility: "staff_only",
      p_activity_type: "donation_pledge",
    });
    expect(adminSwap.error?.code).toBe("23514");

    // delete_supporter_activity: stored type check
    const delPledgeDenied = await admin.rpc("delete_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgCallTimeUser.id,
      p_actor_aal: "aal1",
      p_activity_id: ctPledge.data!.id,
      p_person_id: newPersonId,
    });
    expect(delPledgeDenied.error?.code).toBe("42501");

    const delPledgeOk = await admin.rpc("delete_supporter_activity", {
      p_org_id: orgId,
      p_actor_user_id: orgCallTimeUser.id,
      p_actor_aal: "aal2",
      p_activity_id: ctPledge.data!.id,
      p_person_id: newPersonId,
    });
    expect(delPledgeOk.error).toBeNull();
    expect(delPledgeOk.data).toBe(ctPledge.data!.id);

    // update_member_capabilities
    const capAdminTarget = await admin.rpc("update_member_capabilities", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_membership_id: orgAdminMembershipId,
      p_can_call_time: true,
    });
    expect(capAdminTarget.error?.code).toBe("23514");

    const capOrgDenied = await admin.rpc("update_member_capabilities", {
      p_org_id: orgId,
      p_actor_user_id: orgOrganizerUser.id,
      p_actor_aal: "aal2",
      p_membership_id: orgOrganizerMembershipId,
      p_can_call_time: true,
    });
    expect(capOrgDenied.error?.code).toBe("42501");

    const capToggleOn = await admin.rpc("update_member_capabilities", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_membership_id: orgOrganizerMembershipId,
      p_can_call_time: true,
    });
    expect(capToggleOn.error).toBeNull();
    expect(capToggleOn.data?.can_call_time).toBe(true);

    // Toggle back off so later tests keep orgOrganizerUser non-financial
    const capToggleOff = await admin.rpc("update_member_capabilities", {
      p_org_id: orgId,
      p_actor_user_id: orgAdminUser.id,
      p_actor_aal: "aal2",
      p_membership_id: orgOrganizerMembershipId,
      p_can_call_time: false,
    });
    expect(capToggleOff.error).toBeNull();
    expect(capToggleOff.data?.can_call_time).toBe(false);

    // Check audit_log entries contain no raw emails/phones/notes
    const { data: logs } = await admin
      .from("audit_log")
      .select("action, metadata")
      .eq("org_id", orgId)
      .in("action", [
        "supporter.created",
        "supporter.updated",
        "supporter_activity.created",
        "supporter_activity.deleted",
        "member.capabilities_updated",
      ]);
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(newPersonEmail.toLowerCase());
    expect(serialized).not.toContain("+15559990001");
    expect(serialized).not.toContain("Updated note");
  });

  it("handles link_verified_person_accounts idempotency, active-org filter, and conflict logging cleanly", async () => {
    // Re-running for already linked user returns already_linked with no duplicate audit_log
    const { count: beforeCount } = await admin
      .from("audit_log")
      .select("*", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("action", "person_account.linked");

    const repeat = await admin.rpc("link_verified_person_accounts", {
      p_user_id: supporterUser.id,
      p_verified_email: supporterUser.email,
    });
    expect(repeat.error).toBeNull();
    expect(repeat.data).toEqual([
      {
        org_id: orgId,
        person_id: supporterPersonId,
        status: "already_linked",
      },
    ]);

    const { count: afterCount } = await admin
      .from("audit_log")
      .select("*", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("action", "person_account.linked");
    expect(afterCount).toBe(beforeCount);

    // Suspended org was never linked
    const { data: suspLinks } = await admin
      .from("person_accounts")
      .select("id")
      .eq("org_id", suspendedOrgId);
    expect(suspLinks).toEqual([]);

    // Different user attempting to link to already-linked person fails closed + logs conflict
    const conflictRes = await admin.rpc("link_verified_person_accounts", {
      p_user_id: conflictUser.id,
      p_verified_email: supporterUser.email,
    });
    expect(conflictRes.error).toBeNull();
    expect(conflictRes.data).toEqual([
      {
        org_id: orgId,
        person_id: supporterPersonId,
        status: "conflict",
      },
    ]);

    const { data: paRow } = await admin
      .from("person_accounts")
      .select("user_id")
      .eq("org_id", orgId)
      .eq("person_id", supporterPersonId)
      .single();
    expect(paRow?.user_id).toBe(supporterUser.id);

    const { data: conflictLogs } = await admin
      .from("audit_log")
      .select("action, target_id")
      .eq("org_id", orgId)
      .eq("action", "person_account.link_conflict")
      .eq("target_id", supporterPersonId);
    expect(conflictLogs?.length).toBe(1);
  });

  it("enforces shared engagement/lapsed formula, pledge non-leakage, and portal/portal_activated filter parity", async () => {
    const lapseOrgId = await createTestOrg("c1-lapse");
    const lapseToday = await getOrgToday(lapseOrgId);
    const lapseAdmin = await createTestUser("c1-ladmin");
    const lapseOrg = await createTestUser("c1-lorg");
    const lapseCt = await createTestUser("c1-lct");

    await admin.from("memberships").insert([
      {
        org_id: lapseOrgId,
        user_id: lapseAdmin.id,
        role: "admin",
        can_call_time: false,
      },
      {
        org_id: lapseOrgId,
        user_id: lapseOrg.id,
        role: "organizer",
        can_call_time: false,
      },
      {
        org_id: lapseOrgId,
        user_id: lapseCt.id,
        role: "organizer",
        can_call_time: true,
      },
    ]);

    const sixtyDaysAgoDate = addDaysIso(lapseToday, -60);
    const sixtyDaysAgoTs = `${sixtyDaysAgoDate}T16:00:00Z`;

    const pledgedLapsedId = randomUUID();
    const upcomingId = randomUUID();
    const optedOutLapsedId = randomUUID();

    await admin.from("people").insert([
      {
        id: pledgedLapsedId,
        org_id: lapseOrgId,
        first_name: "Pat",
        last_name: "PledgeOnly",
        email: `pat-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: false,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(pledgedLapsedId),
        created_at: sixtyDaysAgoTs,
      },
      {
        id: upcomingId,
        org_id: lapseOrgId,
        first_name: "Uma",
        last_name: "Upcoming",
        email: `uma-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: false,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(upcomingId),
        created_at: sixtyDaysAgoTs,
      },
      {
        id: optedOutLapsedId,
        org_id: lapseOrgId,
        first_name: "Otto",
        last_name: "OptOut",
        email: `otto-${randomUUID().slice(0, 6)}@example.com`,
        reminders_opt_out: true,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(optedOutLapsedId),
        created_at: sixtyDaysAgoTs,
      },
    ]);

    // Link upcomingId to a portal account
    const portalUser = await createTestUser("c1-lport");
    await admin.from("person_accounts").insert({
      org_id: lapseOrgId,
      person_id: upcomingId,
      user_id: portalUser.id,
    });

    // Completed donation_pledge TODAY for pledgedLapsedId -> must NOT clear is_lapsed or bump last_engaged_on
    await admin.from("supporter_activities").insert({
      org_id: lapseOrgId,
      person_id: pledgedLapsedId,
      activity_type: "donation_pledge",
      status: "completed",
      occurred_on: lapseToday,
      fulfilled_on: lapseToday,
      title: "Big pledge",
      notes: "",
      amount_cents: 100000,
      visibility: "staff_only",
    });

    // Past cancelled/no_show for optedOutLapsedId + upcoming confirmed for upcomingId
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: lapseOrgId,
        title: "Lapse Event",
        description: "Test",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();

    const { data: pastShift } = await admin
      .from("shifts")
      .insert({
        org_id: lapseOrgId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() - 5 * 86400_000).toISOString(),
        ends_at: new Date(Date.now() - 5 * 86400_000 + 3600_000).toISOString(),
      })
      .select("id")
      .single();

    const { data: futureShift } = await admin
      .from("shifts")
      .insert({
        org_id: lapseOrgId,
        event_id: ev!.id,
        starts_at: new Date(Date.now() + 5 * 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 5 * 86400_000 + 3600_000).toISOString(),
      })
      .select("id")
      .single();

    await admin.from("rsvps").insert([
      {
        org_id: lapseOrgId,
        event_id: ev!.id,
        shift_id: pastShift!.id,
        person_id: optedOutLapsedId,
        status: "no_show",
      },
      {
        org_id: lapseOrgId,
        event_id: ev!.id,
        shift_id: futureShift!.id,
        person_id: upcomingId,
        status: "confirmed",
      },
    ]);

    // Non-member supporter rejected by get_org_supporter_summary and list_org_supporters
    const suppSumDenied = await admin.rpc("get_org_supporter_summary", {
      p_org_id: lapseOrgId,
      p_actor_user_id: portalUser.id,
      p_actor_aal: "aal2",
      p_lapsed_days: 30,
    });
    expect(suppSumDenied.error?.code).toBe("42501");

    const suppListDenied = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: portalUser.id,
      p_actor_aal: "aal2",
    });
    expect(suppListDenied.error?.code).toBe("42501");

    // Organizer & aal1 call-time organizer see pledged_donors = null
    const orgSum = await admin.rpc("get_org_supporter_summary", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_lapsed_days: 30,
    });
    expect(orgSum.error).toBeNull();
    expect(orgSum.data?.[0]).toMatchObject({
      total_supporters: 3,
      pledged_donors: null,
      fulfilled_donors: null,
      pledged_total_cents: null,
      fulfilled_total_cents: null,
      portal_activated: 1,
      lapsed_count: 2, // pledgedLapsedId + optedOutLapsedId
      lapsed_days: 30,
    });

    const ctAal1Sum = await admin.rpc("get_org_supporter_summary", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseCt.id,
      p_actor_aal: "aal1",
      p_lapsed_days: 30,
    });
    expect(ctAal1Sum.data?.[0]?.pledged_donors).toBeNull();
    expect(ctAal1Sum.data?.[0]?.fulfilled_donors).toBeNull();
    expect(ctAal1Sum.data?.[0]?.pledged_total_cents).toBeNull();
    expect(ctAal1Sum.data?.[0]?.fulfilled_total_cents).toBeNull();

    // Admin aal2 & call-time organizer aal2 see completed pledge under fulfilled_donors/fulfilled_total_cents
    for (const [uid, aal] of [
      [lapseAdmin.id, "aal2"],
      [lapseCt.id, "aal2"],
    ] as const) {
      const finSum = await admin.rpc("get_org_supporter_summary", {
        p_org_id: lapseOrgId,
        p_actor_user_id: uid,
        p_actor_aal: aal,
        p_lapsed_days: 30,
      });
      expect(finSum.error).toBeNull();
      expect(finSum.data?.[0]?.pledged_donors).toBe(0);
      expect(finSum.data?.[0]?.fulfilled_donors).toBe(1);
      expect(finSum.data?.[0]?.pledged_total_cents).toBe(0);
      expect(finSum.data?.[0]?.fulfilled_total_cents).toBe(100000);
      expect(finSum.data?.[0]?.lapsed_count).toBe(2);
    }

    // list_org_supporters rejects donation_pledge filter for non-financial caller
    const denyFilter = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_type: "donation_pledge",
    });
    expect(denyFilter.error?.code).toBe("42501");

    // Non-financial list redacts donation_pledge from activity_count/types AND keeps is_lapsed = true
    const orgList = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_type: "lapsed",
    });
    expect(orgList.error).toBeNull();
    expect(orgList.data?.map((r) => r.person_id).sort()).toEqual(
      [optedOutLapsedId, pledgedLapsedId].sort(),
    );
    const patNonFin = orgList.data!.find((r) => r.person_id === pledgedLapsedId)!;
    expect(patNonFin.activity_count).toBe(0);
    expect(patNonFin.activity_types).toEqual([]);
    expect(patNonFin.is_lapsed).toBe(true);
    expect(patNonFin.last_engaged_on).toBe(sixtyDaysAgoDate);
    expect(patNonFin.total_count).toBe(2);

    // Financial caller sees donation_pledge filter and redacted types restored, still lapsed
    const finFilter = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseAdmin.id,
      p_actor_aal: "aal2",
      p_type: "donation_pledge",
    });
    expect(finFilter.error).toBeNull();
    expect(finFilter.data?.length).toBe(1);
    expect(finFilter.data?.[0]?.person_id).toBe(pledgedLapsedId);
    expect(finFilter.data?.[0]?.activity_types).toEqual(["donation_pledge"]);
    expect(finFilter.data?.[0]?.is_lapsed).toBe(true);
    expect(finFilter.data?.[0]?.last_engaged_on).toBe(sixtyDaysAgoDate);

    // Guardrail #2: 'portal' and 'portal_activated' return identical results
    const portalA = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_type: "portal",
    });
    const portalB = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_type: "portal_activated",
    });
    expect(portalA.error).toBeNull();
    expect(portalB.error).toBeNull();
    expect(portalA.data).toEqual(portalB.data);
    expect(portalA.data?.map((r) => r.person_id)).toEqual([upcomingId]);

    // Adding an outreach_touch today clears lapsed and updates last_contacted_on; deleting reverts cleanly
    const touch = await admin.rpc("create_supporter_activity", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_person_id: pledgedLapsedId,
      p_activity_type: "outreach_touch",
      p_status: "completed",
      p_occurred_on: lapseToday,
      p_title: "Check-in call",
      p_notes: "",
      p_amount_cents: null as unknown as number,
    });
    expect(touch.error).toBeNull();

    const afterTouch = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_search: "PledgeOnly",
    });
    expect(afterTouch.data?.[0]?.is_lapsed).toBe(false);
    expect(afterTouch.data?.[0]?.last_contacted_on).toBe(lapseToday);
    expect(afterTouch.data?.[0]?.last_engaged_on).toBe(lapseToday);

    await admin.rpc("delete_supporter_activity", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_activity_id: touch.data!.id,
      p_person_id: pledgedLapsedId,
    });

    const afterDelete = await admin.rpc("list_org_supporters", {
      p_org_id: lapseOrgId,
      p_actor_user_id: lapseOrg.id,
      p_actor_aal: "aal1",
      p_search: "PledgeOnly",
    });
    expect(afterDelete.data?.[0]?.is_lapsed).toBe(true);
    expect(afterDelete.data?.[0]?.last_contacted_on).toBeNull();
    expect(afterDelete.data?.[0]?.last_engaged_on).toBe(sixtyDaysAgoDate);
  });

  it("cascades person deletion to person_accounts and supporter_activities while preserving SET NULL on created_by_person_id", async () => {
    const casOrgId = await createTestOrg("c1-cas");
    const casToday = await getOrgToday(casOrgId);
    const creatorUser = await createTestUser("c1-creator");
    const targetUser = await createTestUser("c1-target");

    await admin.from("memberships").insert({
      org_id: casOrgId,
      user_id: creatorUser.id,
      role: "organizer",
      can_call_time: false,
    });

    const creatorPersonId = randomUUID();
    const targetPersonId = randomUUID();

    await admin.from("people").insert([
      {
        id: creatorPersonId,
        org_id: casOrgId,
        first_name: "Creator",
        last_name: "Staff",
        email: creatorUser.email.toLowerCase(),
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(creatorPersonId),
      },
      {
        id: targetPersonId,
        org_id: casOrgId,
        first_name: "Target",
        last_name: "Supporter",
        email: targetUser.email.toLowerCase(),
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(targetPersonId),
      },
    ]);

    await admin.rpc("link_verified_person_accounts", {
      p_user_id: creatorUser.id,
      p_verified_email: creatorUser.email,
    });
    await admin.rpc("link_verified_person_accounts", {
      p_user_id: targetUser.id,
      p_verified_email: targetUser.email,
    });

    const act = await admin.rpc("create_supporter_activity", {
      p_org_id: casOrgId,
      p_actor_user_id: creatorUser.id,
      p_actor_aal: "aal1",
      p_person_id: targetPersonId,
      p_activity_type: "yard_sign",
      p_status: "completed",
      p_occurred_on: casToday,
      p_title: "Delivered sign",
      p_notes: "",
      p_amount_cents: null as unknown as number,
    });
    expect(act.error).toBeNull();
    expect(act.data?.created_by_person_id).toBe(creatorPersonId);

    // Deleting creator sets created_by_person_id = NULL while preserving the activity row and org_id.
    await admin.from("people").delete().eq("id", creatorPersonId);
    const { data: afterCreatorDel } = await admin
      .from("supporter_activities")
      .select("id, org_id, created_by_person_id")
      .eq("id", act.data!.id)
      .single();
    expect(afterCreatorDel).toEqual({
      id: act.data!.id,
      org_id: casOrgId,
      created_by_person_id: null,
    });

    // Deleting target cascades both person_accounts and supporter_activities.
    await admin.from("people").delete().eq("id", targetPersonId);
    const { data: remPa } = await admin
      .from("person_accounts")
      .select("id")
      .eq("person_id", targetPersonId);
    const { data: remAct } = await admin
      .from("supporter_activities")
      .select("id")
      .eq("person_id", targetPersonId);
    expect(remPa).toEqual([]);
    expect(remAct).toEqual([]);
  });
});
