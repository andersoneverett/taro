import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { PATCH as memberPatch } from "@/app/api/orgs/[orgSlug]/members/[membershipId]/route";
import { GET as membersGet } from "@/app/api/orgs/[orgSlug]/members/route";
import {
  DELETE as activityDelete,
  PATCH as activityPatch,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/activities/[activityId]/route";
import { POST as activityPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/activities/route";
import {
  GET as personGet,
  PATCH as personPatch,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import {
  GET as peopleGet,
  POST as peoplePost,
} from "@/app/api/orgs/[orgSlug]/people/route";
import { formatOrgLocalDate, subtractDaysIso } from "@/lib/crm/supporter-data";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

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

describe("Batch C1 Stage C1-3: Supporter CRM, Activities, Member Capabilities & /me APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgASlug = "";
  let orgAId = "";
  let orgBSlug = "";
  let orgBId = "";
  let suspSlug = "";
  let suspId = "";
  let orgToday = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let orgAOrganizer!: { id: string; email: string; jar: CookieJar; membershipId: string };
  let orgACallTime!: { id: string; email: string; jar: CookieJar; membershipId: string };
  let orgBAdmin!: { id: string; email: string; jar: CookieJar };
  let platformAdmin!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };
  let outsiderUser!: { id: string; email: string; jar: CookieJar };

  let lapsedPledgePersonId = "";
  let lapsedPledgeActivityId = "";
  let orgBPersonId = "";
  let portalPersonId = "";
  let sixtyDaysAgoDate = "";

  async function createUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  beforeAll(async () => {
    orgASlug = `c13-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c13-b-${randomUUID().slice(0, 8)}`;
    suspSlug = `c13-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C1-3 Org A", slug: orgASlug, timezone: "America/New_York", status: "active" },
        { name: "C1-3 Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" },
        { name: "C1-3 Suspended", slug: suspSlug, timezone: "America/New_York", status: "suspended", suspended_at: new Date().toISOString() },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    orgBId = orgs.find((o) => o.slug === orgBSlug)!.id;
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, orgBId, suspId);

    orgToday = formatOrgLocalDate(new Date(), "America/New_York");
    sixtyDaysAgoDate = subtractDaysIso(orgToday, 60);

    const [aU, oU, ctU, bU, pU, sU, outU] = await Promise.all([
      createUser("c13-adma"),
      createUser("c13-orga"),
      createUser("c13-cta"),
      createUser("c13-admb"),
      createUser("c13-plat"),
      createUser("c13-supp"),
      createUser("c13-out"),
    ]);

    await admin.from("platform_admins").insert({ user_id: pU.id });

    const { data: memberships, error: mErr } = await admin
      .from("memberships")
      .insert([
        { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
        { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
        { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
        { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
        { org_id: orgBId, user_id: bU.id, role: "admin", can_call_time: false },
      ])
      .select("id, user_id, org_id");
    if (mErr || !memberships) throw mErr;

    const [aJar, oJar, ctJar, bJar, pJar, sJar, outJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(bU.email),
      signInUserViaMagicLink(pU.email),
      signInUserViaMagicLink(sU.email),
      signInUserViaMagicLink(outU.email),
    ]);

    // Elevate admins and platform_admin to aal2; leave ctJar at aal1 initially.
    await Promise.all([
      enrollAndVerifyTotp(aJar),
      enrollAndVerifyTotp(bJar),
      enrollAndVerifyTotp(pJar),
    ]);

    adminA = { ...aU, jar: aJar };
    orgAOrganizer = {
      ...oU,
      jar: oJar,
      membershipId: memberships.find((m) => m.user_id === oU.id)!.id,
    };
    orgACallTime = {
      ...ctU,
      jar: ctJar,
      membershipId: memberships.find((m) => m.user_id === ctU.id)!.id,
    };
    orgBAdmin = { ...bU, jar: bJar };
    platformAdmin = { ...pU, jar: pJar };
    supporterUser = { ...sU, jar: sJar };
    outsiderUser = { ...outU, jar: outJar };

    // Seed people
    lapsedPledgePersonId = randomUUID();
    orgBPersonId = randomUUID();
    portalPersonId = randomUUID();
    const sixtyTs = `${sixtyDaysAgoDate}T16:00:00Z`;

    const nowIso = new Date().toISOString();
    const { error: pErr } = await admin.from("people").insert([
      {
        id: lapsedPledgePersonId,
        org_id: orgAId,
        first_name: "Pat",
        last_name: "Pledge",
        email: `pat-${randomUUID().slice(0, 6)}@example.com`,
        notes: "Donor note",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(lapsedPledgePersonId),
        created_at: sixtyTs,
      },
      {
        id: orgBPersonId,
        org_id: orgBId,
        first_name: "Bea",
        last_name: "OrgB",
        email: `bea-${randomUUID().slice(0, 6)}@example.com`,
        notes: "Org B note",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(orgBPersonId),
        created_at: nowIso,
      },
      {
        id: portalPersonId,
        org_id: orgAId,
        first_name: "Sam",
        last_name: "Portal",
        email: supporterUser.email,
        notes: "SECRET_STAFF_NOTE",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(portalPersonId),
        created_at: nowIso,
      },
    ]);
    if (pErr) throw pErr;

    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: portalPersonId,
      user_id: supporterUser.id,
    });

    // Seed completed donation_pledge today for lapsedPledgePersonId
    const { data: pledge, error: pledgeErr } = await admin
      .from("supporter_activities")
      .insert({
        org_id: orgAId,
        person_id: lapsedPledgePersonId,
        activity_type: "donation_pledge",
        status: "completed",
        occurred_on: orgToday,
        fulfilled_on: orgToday,
        title: "Call time pledge",
        notes: "Confidential pledge note",
        amount_cents: 50000,
        visibility: "staff_only",
        created_by: adminA.id,
      })
      .select("id")
      .single();
    if (pledgeErr || !pledge) throw pledgeErr;
    lapsedPledgeActivityId = pledge.id;

    // Seed a staff_only activity + a supporter_visible activity with secret notes for portalPersonId
    await admin.from("supporter_activities").insert([
      {
        org_id: orgAId,
        person_id: portalPersonId,
        activity_type: "custom",
        status: "completed",
        occurred_on: orgToday,
        title: "SECRET_STAFF_ACTIVITY",
        notes: "SECRET_STAFF_ACTIVITY_NOTE",
        amount_cents: null,
        visibility: "staff_only",
        created_by: adminA.id,
      },
      {
        org_id: orgAId,
        person_id: portalPersonId,
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: orgToday,
        title: "Front Yard Sign",
        notes: "SECRET_ACTIVITY_NOTE",
        amount_cents: null,
        visibility: "supporter_visible",
        created_by: adminA.id,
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

  it("handles GET/POST /people RBAC, duplicate email 409, suspended org read-only, and token-hash omission", async () => {
    // Supporter gets 403 on directory & create
    const suppList = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(suppList.status).toBe(403);

    const suppPost = await peoplePost(
      makeRequest(`/api/orgs/${orgASlug}/people`, {
        method: "POST",
        jar: supporterUser.jar,
        json: { first_name: "A", last_name: "B", email: "ab@example.com" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(suppPost.status).toBe(403);

    // platform_admin can GET but cannot POST without org membership
    const platList = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people`, { jar: platformAdmin.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(platList.status).toBe(200);
    expect(platList.headers.get("cache-control")).toBe("no-store");
    const platJson = (await platList.json()) as {
      summary: {
        pledged_donors: number | null;
        fulfilled_donors: number | null;
        pledged_total_cents: number | null;
        fulfilled_total_cents: number | null;
      };
    };
    expect(platJson.summary.pledged_donors).toBe(0);
    expect(platJson.summary.fulfilled_donors).toBe(1);
    expect(platJson.summary.pledged_total_cents).toBe(0);
    expect(platJson.summary.fulfilled_total_cents).toBe(50000);

    const platPost = await peoplePost(
      makeRequest(`/api/orgs/${orgASlug}/people`, {
        method: "POST",
        jar: platformAdmin.jar,
        json: { first_name: "P", last_name: "A", email: "pa@example.com" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(platPost.status).toBe(403);

    // Suspended org allows GET but blocks POST
    const suspGet = await peopleGet(
      makeRequest(`/api/orgs/${suspSlug}/people`, { jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: suspSlug }) },
    );
    expect(suspGet.status).toBe(200);

    const suspPost = await peoplePost(
      makeRequest(`/api/orgs/${suspSlug}/people`, {
        method: "POST",
        jar: adminA.jar,
        json: { first_name: "S", last_name: "U", email: "su@example.com" },
      }),
      { params: Promise.resolve({ orgSlug: suspSlug }) },
    );
    expect(suspPost.status).toBe(403);

    // Organizer creates supporter (201) without leaking unsubscribe_token_hash
    const newEmail = `crm-${randomUUID().slice(0, 6)}@example.com`;
    const createdRes = await peoplePost(
      makeRequest(`/api/orgs/${orgASlug}/people`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: {
          first_name: "Jordan",
          last_name: "Field",
          email: newEmail.toUpperCase(),
          phone: "+15551112222",
          notes: "Met at coffee shop",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get("cache-control")).toBe("no-store");
    const createdJson = (await createdRes.json()) as {
      person: Record<string, unknown>;
    };
    expect(createdJson.person.email).toBe(newEmail);
    expect(createdJson.person).not.toHaveProperty("unsubscribe_token_hash");
    expect(createdJson.person).not.toHaveProperty("unsubscribe_key_version");

    // Duplicate email -> 409
    const dupRes = await peoplePost(
      makeRequest(`/api/orgs/${orgASlug}/people`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          first_name: "Jordan",
          last_name: "Dup",
          email: newEmail,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(dupRes.status).toBe(409);

    // PATCH supporter updates cleanly
    const createdId = String(createdJson.person.id);
    const patchRes = await personPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${createdId}`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: {
          first_name: "Jordan",
          last_name: "Updated",
          phone: null,
          notes: "Updated CRM note",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: createdId }) },
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      person: { last_name: string; notes: string };
    };
    expect(patchJson.person.last_name).toBe("Updated");
    expect(patchJson.person.notes).toBe("Updated CRM note");
    expect(patchJson.person).not.toHaveProperty("unsubscribe_token_hash");
  });

  it("enforces financial non-leakage, per-org can_call_time aal1 vs aal2 MFA step-up, immutability, and future-date guard", async () => {
    // Plain organizer sees pledged_donors: null & forbidden on donation_pledge filter
    const orgDir = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people`, { jar: orgAOrganizer.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgDir.status).toBe(200);
    const orgDirJson = (await orgDir.json()) as {
      summary: { pledged_donors: number | null };
    };
    expect(orgDirJson.summary.pledged_donors).toBeNull();

    const orgPledgeFilter = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?type=donation_pledge`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgPledgeFilter.status).toBe(403);
    expect(((await orgPledgeFilter.json()) as { code: string }).code).toBe(
      "forbidden",
    );

    // Profile for plain organizer omits donation_pledge AND keeps is_lapsed = true
    const orgProf = await personGet(
      makeRequest(`/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}`, {
        jar: orgAOrganizer.jar,
      }),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
        }),
      },
    );
    expect(orgProf.status).toBe(200);
    const orgProfJson = (await orgProf.json()) as {
      engagement: { is_lapsed: boolean; last_engaged_on: string };
      activities: Array<{ activity_type: string }>;
      permissions: { can_access_financials: boolean; can_delete: boolean };
    };
    expect(orgProfJson.engagement.is_lapsed).toBe(true);
    expect(orgProfJson.engagement.last_engaged_on).toBe(sixtyDaysAgoDate);
    expect(orgProfJson.activities).toEqual([]);
    expect(orgProfJson.permissions.can_access_financials).toBe(false);
    expect(orgProfJson.permissions.can_delete).toBe(false);

    // Completed future date rejected (422)
    const tomorrow = subtractDaysIso(orgToday, -1);
    const futureRes = await activityPost(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities`,
        {
          method: "POST",
          jar: orgAOrganizer.jar,
          json: {
            activity_type: "yard_sign",
            status: "completed",
            occurred_on: tomorrow,
            title: "Future sign",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
        }),
      },
    );
    expect(futureRes.status).toBe(422);

    // call_time organizer at aal1 gets mfa_required on donation_pledge filter & CRUD,
    // while still able to create non-financial activities!
    const ctAal1Filter = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?type=donation_pledge`, {
        jar: orgACallTime.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctAal1Filter.status).toBe(403);
    expect(((await ctAal1Filter.json()) as { code: string }).code).toBe(
      "mfa_required",
    );

    const ctAal1PostPledge = await activityPost(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities`,
        {
          method: "POST",
          jar: orgACallTime.jar,
          json: {
            activity_type: "donation_pledge",
            status: "planned",
            occurred_on: orgToday,
            title: "Pledge at aal1",
            amount_cents: 10000,
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
        }),
      },
    );
    expect(ctAal1PostPledge.status).toBe(403);
    expect(((await ctAal1PostPledge.json()) as { code: string }).code).toBe(
      "mfa_required",
    );

    const ctAal1PatchPledge = await activityPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${lapsedPledgeActivityId}`,
        {
          method: "PATCH",
          jar: orgACallTime.jar,
          json: {
            status: "cancelled",
            occurred_on: orgToday,
            title: "Edit pledge at aal1",
            amount_cents: 50000,
            visibility: "staff_only",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: lapsedPledgeActivityId,
        }),
      },
    );
    expect(ctAal1PatchPledge.status).toBe(403);
    expect(((await ctAal1PatchPledge.json()) as { code: string }).code).toBe(
      "mfa_required",
    );

    const ctAal1DelPledge = await activityDelete(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${lapsedPledgeActivityId}`,
        { method: "DELETE", jar: orgACallTime.jar },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: lapsedPledgeActivityId,
        }),
      },
    );
    expect(ctAal1DelPledge.status).toBe(403);
    expect(((await ctAal1DelPledge.json()) as { code: string }).code).toBe(
      "mfa_required",
    );

    // Non-financial outreach_touch works at aal1 and updates engagement; delete reverts
    const touchRes = await activityPost(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities`,
        {
          method: "POST",
          jar: orgACallTime.jar,
          json: {
            activity_type: "outreach_touch",
            status: "completed",
            occurred_on: orgToday,
            title: "Called supporter",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
        }),
      },
    );
    expect(touchRes.status).toBe(201);
    const touchId = ((await touchRes.json()) as { activity: { id: string } })
      .activity.id;

    // Non-financial organizer trying to swap outreach_touch -> donation_pledge gets 403
    const swapDenied = await activityPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${touchId}`,
        {
          method: "PATCH",
          jar: orgAOrganizer.jar,
          json: {
            activity_type: "donation_pledge",
            status: "completed",
            occurred_on: orgToday,
            title: "Swap attempt",
            amount_cents: 5000,
            visibility: "staff_only",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: touchId,
        }),
      },
    );
    expect(swapDenied.status).toBe(403);

    // Admin trying to swap type gets 422
    const adminSwap = await activityPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${touchId}`,
        {
          method: "PATCH",
          jar: adminA.jar,
          json: {
            activity_type: "donation_pledge",
            status: "completed",
            occurred_on: orgToday,
            title: "Admin swap attempt",
            amount_cents: 5000,
            visibility: "staff_only",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: touchId,
        }),
      },
    );
    expect(adminSwap.status).toBe(422);

    // Delete outreach_touch reverts engagement back to lapsed
    const delTouch = await activityDelete(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${touchId}`,
        { method: "DELETE", jar: orgAOrganizer.jar },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: touchId,
        }),
      },
    );
    expect(delTouch.status).toBe(200);

    // After TOTP step-up (aal2), call_time organizer accesses donation_pledge cleanly
    await enrollAndVerifyTotp(orgACallTime.jar);
    const ctAal2Filter = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?type=donation_pledge`, {
        jar: orgACallTime.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctAal2Filter.status).toBe(200);
    const ctAal2Json = (await ctAal2Filter.json()) as {
      summary: {
        pledged_donors: number;
        fulfilled_donors: number;
        pledged_total_cents: number;
        fulfilled_total_cents: number;
      };
      people: Array<{ person_id: string }>;
    };
    expect(ctAal2Json.summary.pledged_donors).toBe(0);
    expect(ctAal2Json.summary.fulfilled_donors).toBe(1);
    expect(ctAal2Json.summary.pledged_total_cents).toBe(0);
    expect(ctAal2Json.summary.fulfilled_total_cents).toBe(50000);
    expect(ctAal2Json.people.map((p) => p.person_id)).toEqual([
      lapsedPledgePersonId,
    ]);

    const ctAal2Patch = await activityPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${lapsedPledgePersonId}/activities/${lapsedPledgeActivityId}`,
        {
          method: "PATCH",
          jar: orgACallTime.jar,
          json: {
            status: "completed",
            occurred_on: orgToday,
            title: "Updated pledge",
            notes: "Updated donor note",
            amount_cents: 60000,
            visibility: "staff_only",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: lapsedPledgePersonId,
          activityId: lapsedPledgeActivityId,
        }),
      },
    );
    expect(ctAal2Patch.status).toBe(200);
  });

  it("enforces member capabilities, clears can_call_time on admin promotion, and enforces cross-org isolation", async () => {
    // Toggle can_call_time on organizer
    const capOn = await memberPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/members/${orgAOrganizer.membershipId}`,
        {
          method: "PATCH",
          jar: adminA.jar,
          json: { can_call_time: true },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          membershipId: orgAOrganizer.membershipId,
        }),
      },
    );
    expect(capOn.status).toBe(200);
    const capOnJson = (await capOn.json()) as {
      membership: { can_call_time: boolean };
    };
    expect(capOnJson.membership.can_call_time).toBe(true);

    // Reflected in GET /members
    const listMembers = await membersGet(
      makeRequest(`/api/orgs/${orgASlug}/members`, { jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(listMembers.status).toBe(200);
    const membersJson = (await listMembers.json()) as {
      members: Array<{ membership_id: string; can_call_time: boolean }>;
    };
    expect(
      membersJson.members.find(
        (m) => m.membership_id === orgAOrganizer.membershipId,
      )?.can_call_time,
    ).toBe(true);

    // Promoting organizer (can_call_time: true) -> admin clears can_call_time: false atomically
    const promote = await memberPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/members/${orgAOrganizer.membershipId}`,
        {
          method: "PATCH",
          jar: adminA.jar,
          json: { role: "admin" },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          membershipId: orgAOrganizer.membershipId,
        }),
      },
    );
    expect(promote.status).toBe(200);
    const promoteJson = (await promote.json()) as {
      membership: { role: string; can_call_time: boolean };
    };
    expect(promoteJson.membership.role).toBe("admin");
    expect(promoteJson.membership.can_call_time).toBe(false);

    // Setting can_call_time on an admin membership fails 422
    const capAdmin = await memberPatch(
      makeRequest(
        `/api/orgs/${orgASlug}/members/${orgAOrganizer.membershipId}`,
        {
          method: "PATCH",
          jar: adminA.jar,
          json: { can_call_time: true },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          membershipId: orgAOrganizer.membershipId,
        }),
      },
    );
    expect(capAdmin.status).toBe(422);

    // Cross-org isolation: Org A admin cannot read Org B person
    const crossGet = await personGet(
      makeRequest(`/api/orgs/${orgASlug}/people/${orgBPersonId}`, {
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: orgBPersonId }) },
    );
    expect(crossGet.status).toBe(404);

    const crossAdmin = await personGet(
      makeRequest(`/api/orgs/${orgBSlug}/people/${orgBPersonId}`, {
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgBSlug, personId: orgBPersonId }) },
    );
    expect(crossAdmin.status).toBe(403);
    void orgBAdmin;
  });

  it("serves allowlisted /me projection and derives profile engagement + /me impact counts from FULL history (>50 rows)", async () => {
    // 1. Verify /me strictly excludes notes, staff_only activities, and unsubscribe_token_hash
    const meRes = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("cache-control")).toBe("no-store");
    const meText = await meRes.text();
    expect(meText).not.toContain("SECRET_STAFF_NOTE");
    expect(meText).not.toContain("SECRET_STAFF_ACTIVITY");
    expect(meText).not.toContain("SECRET_ACTIVITY_NOTE");
    expect(meText).not.toContain("unsubscribe_token_hash");
    expect(meText).not.toContain('"notes"');
    const meJson = JSON.parse(meText) as {
      linked: boolean;
      impact: { attendedShifts: number; upcomingShifts: number; totalActivities: number };
      activities: Array<{ title: string }>;
    };
    expect(meJson.linked).toBe(true);
    expect(meJson.activities.map((a) => a.title)).toContain("Front Yard Sign");

    // Unlinked staff gets { linked: false }
    const unlinkedRes = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(unlinkedRes.status).toBe(200);
    expect(((await unlinkedRes.json()) as { linked: boolean }).linked).toBe(false);

    // Unrelated outsider gets 403
    const outRes = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: outsiderUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(outRes.status).toBe(403);

    // 2. Full-history accuracy guardrail (>50 supporter_visible activities)
    const oldTouchDate = subtractDaysIso(orgToday, 55);
    const bulkRows = Array.from({ length: 51 }, (_, idx) => ({
      org_id: orgAId,
      person_id: portalPersonId,
      activity_type: idx === 50 ? "outreach_touch" : "custom",
      status: "completed",
      occurred_on: idx === 50 ? oldTouchDate : subtractDaysIso(orgToday, idx + 1),
      title: `Bulk activity ${idx + 1}`,
      notes: "",
      amount_cents: null,
      visibility: "supporter_visible",
      created_by: adminA.id,
    }));
    const { error: bulkErr } = await admin
      .from("supporter_activities")
      .insert(bulkRows);
    if (bulkErr) throw bulkErr;

    // Total supporter_visible = 1 (Front Yard Sign) + 51 = 52
    const meFull = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    const meFullJson = (await meFull.json()) as {
      impact: { totalActivities: number };
      activities: unknown[];
    };
    expect(meFullJson.activities.length).toBe(50);
    expect(meFullJson.impact.totalActivities).toBe(52);

    // Profile engagement reflects outreach_touch BEYOND the 50-row slice
    const profFull = await personGet(
      makeRequest(`/api/orgs/${orgASlug}/people/${portalPersonId}`, {
        jar: adminA.jar,
      }),
      {
        params: Promise.resolve({
          orgSlug: orgASlug,
          personId: portalPersonId,
        }),
      },
    );
    const profFullJson = (await profFull.json()) as {
      engagement: { last_contacted_on: string | null };
      activities: unknown[];
      activities_pagination: { total_count: number; has_more: boolean };
    };
    expect(profFullJson.activities.length).toBe(50);
    expect(profFullJson.activities_pagination.total_count).toBe(53); // 52 visible + 1 staff_only
    expect(profFullJson.activities_pagination.has_more).toBe(true);
    expect(profFullJson.engagement.last_contacted_on).toBe(oldTouchDate);
  });
});
