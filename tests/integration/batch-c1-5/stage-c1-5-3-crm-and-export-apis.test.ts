import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { PATCH as activityPatch } from "@/app/api/orgs/[orgSlug]/people/[personId]/activities/[activityId]/route";
import { POST as activityPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/activities/route";
import {
  GET as personGet,
  PATCH as personPatch,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { GET as peopleCsvGet } from "@/app/api/orgs/[orgSlug]/people/export.csv/route";
import {
  GET as peopleGet,
  POST as peoplePost,
} from "@/app/api/orgs/[orgSlug]/people/route";
import { formatOrgLocalDate, subtractDaysIso } from "@/lib/crm/supporter-data";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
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

describe("Batch C1.5 Stage C1.5-3: Upgraded CRM, Profile, Fulfillment, Export & /me APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSuppressions: string[] = [];

  let orgASlug = "";
  let orgAId = "";
  let orgBSlug = "";
  let orgBId = "";
  let orgToday = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let orgAOrganizer!: { id: string; email: string; jar: CookieJar };
  let orgACallTime!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };

  let ownerPersonId = "";
  let portalPersonId = "";
  let orgBSegmentId = "";
  let finSegmentId = "";
  let tagId = "";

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

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    createdAt?: string;
    doNotContact?: boolean;
    badPhone?: boolean;
    sourceCode?: string | null;
    wardPrecinct?: string | null;
    skills?: string[];
    referralCode?: string | null;
    ownerPersonId?: string | null;
    notes?: string;
  }) {
    const id = randomUUID();
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email: (
        params.email ??
        `${params.firstName.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "p"}-${randomUUID().slice(0, 8)}@example.com`
      ).toLowerCase(),
      phone: params.phone ?? null,
      notes: params.notes ?? "",
      do_not_contact: params.doNotContact ?? false,
      do_not_contact_at: params.doNotContact ? new Date().toISOString() : null,
      bad_phone: params.badPhone ?? false,
      source_code: params.sourceCode ?? null,
      ward_precinct: params.wardPrecinct ?? null,
      skills: params.skills ?? [],
      referral_code: params.referralCode ?? null,
      owner_person_id: params.ownerPersonId ?? null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
      created_at: params.createdAt ?? new Date().toISOString(),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c153-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c153-b-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C1.5-3 Org A", slug: orgASlug, timezone: "America/New_York", status: "active" },
        { name: "C1.5-3 Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    orgBId = orgs.find((o) => o.slug === orgBSlug)!.id;
    createdOrgIds.push(orgAId, orgBId);
    orgToday = formatOrgLocalDate(new Date(), "America/New_York");

    const [aU, oU, ctU, sU] = await Promise.all([
      createUser("c153-adma"),
      createUser("c153-orga"),
      createUser("c153-cta"),
      createUser("c153-supp"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
    ]);

    const [aJar, oJar, ctJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await enrollAndVerifyTotp(aJar);

    adminA = { ...aU, jar: aJar };
    orgAOrganizer = { ...oU, jar: oJar };
    orgACallTime = { ...ctU, jar: ctJar };
    supporterUser = { ...sU, jar: sJar };

    ownerPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Olivia",
      lastName: "Owner",
      email: oU.email,
    });
    portalPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sam",
      lastName: "Portal",
      email: sU.email,
      sourceCode: "SECRET_SOURCE_CODE",
      wardPrecinct: "SECRET_WARD_9",
      skills: ["SECRET_SKILL"],
      ownerPersonId,
      notes: "SECRET_INTERNAL_NOTES",
      doNotContact: true,
    });

    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: ownerPersonId, user_id: oU.id },
      { org_id: orgAId, person_id: portalPersonId, user_id: sU.id },
    ]);

    // Seed tag & attach to portalPersonId
    const { data: tag } = await admin
      .from("supporter_tags")
      .insert({ org_id: orgAId, name: "SECRET_TAG", slug: "secret-tag", color: "#5B3E8C" })
      .select("id")
      .single();
    tagId = tag!.id;
    await admin.from("person_tags").insert({
      org_id: orgAId,
      person_id: portalPersonId,
      tag_id: tagId,
    });
    await admin.from("person_external_ids").insert({
      org_id: orgAId,
      person_id: portalPersonId,
      system: "van",
      external_id: "SECRET_VAN_999",
    });

    // Seed Org B segment (for cross-org 404) & Org A financial segment
    const { data: bSeg } = await admin
      .from("saved_segments")
      .insert({
        org_id: orgBId,
        name: "OrgB Seg",
        description: "",
        filter_spec: {},
        requires_financial_access: false,
      })
      .select("id")
      .single();
    orgBSegmentId = bSeg!.id;

    const { data: fSeg } = await admin
      .from("saved_segments")
      .insert({
        org_id: orgAId,
        name: "Pledged Donors",
        description: "",
        filter_spec: { activity_type: "donation_pledge" },
        requires_financial_access: true,
      })
      .select("id")
      .single();
    finSegmentId = fSeg!.id;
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

  it("upgrades GET/POST /people with C1.5 fields, segment_id scoping, include_dnc, show_rate sorting, and pledged vs fulfilled totals", async () => {
    // 1. POST /people with C1.5 fields omits token hashes
    const newEmail = `c153-new-${randomUUID().slice(0, 6)}@example.com`;
    const createRes = await peoplePost(
      makeRequest(`/api/orgs/${orgASlug}/people`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: {
          first_name: "Maya",
          last_name: "Organizer",
          email: newEmail,
          phone: "+15551234567",
          source_code: "house-party",
          ward_precinct: "Ward 4",
          preferred_language: "es",
          skills: ["  Spanish ", "spanish", "Canvass"],
          availability: ["weekends"],
          interests: ["housing"],
          owner_person_id: ownerPersonId,
          next_action_at: orgToday,
          pipeline_stage: "leader",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      person: { id: string; skills: string[]; ward_precinct: string; pipeline_stage: string };
    };
    const mayaId = createdJson.person.id;
    expect(createdJson.person.skills).toEqual(["spanish", "canvass"]);
    expect(createdJson.person.ward_precinct).toBe("Ward 4");
    expect(createdJson.person.pipeline_stage).toBe("leader");
    expect(JSON.stringify(createdJson)).not.toContain("unsubscribe_token_hash");

    // 2. Seed reliability fixtures: pTwo (2/2 = 1.0) vs pFour (3/4 = 0.75)
    const pTwo = await insertPerson({ orgId: orgAId, firstName: "Two", lastName: "Shifts" });
    const pFour = await insertPerson({ orgId: orgAId, firstName: "Four", lastName: "Shifts" });

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C1.5-3 Reliability Event",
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
            org_id: orgAId,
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
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[0]!, person_id: pTwo, status: "attended" },
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[1]!, person_id: pTwo, status: "attended" },
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[0]!, person_id: pFour, status: "attended" },
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[1]!, person_id: pFour, status: "attended" },
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[2]!, person_id: pFour, status: "attended" },
      { org_id: orgAId, event_id: ev!.id, shift_id: shiftIds[3]!, person_id: pFour, status: "no_show" },
    ]);

    // 3. sort_by=show_rate puts 3+ shift supporter (pFour: 3/4) before 2-shift supporter (pTwo: 2/2)
    const sortedRes = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?sort_by=show_rate&type=attended`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(sortedRes.status).toBe(200);
    const sortedJson = (await sortedRes.json()) as {
      people: Array<{ person_id: string }>;
      summary: {
        pledged_donors: number | null;
        fulfilled_donors: number | null;
        pledged_total_cents: number | null;
        fulfilled_total_cents: number | null;
      };
    };
    expect(sortedJson.people[0]?.person_id).toBe(pFour);
    expect(sortedJson.summary.pledged_donors).toBeNull();
    expect(sortedJson.summary.fulfilled_donors).toBeNull();
    expect(sortedJson.summary.pledged_total_cents).toBeNull();
    expect(sortedJson.summary.fulfilled_total_cents).toBeNull();

    // 4. Ad-hoc filters & all_including_dnc -> 422
    const skillRes = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?skill=spanish&ward_precinct=Ward+4`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(skillRes.status).toBe(200);
    expect(
      ((await skillRes.json()) as { people: Array<{ person_id: string }> }).people.map(
        (p) => p.person_id,
      ),
    ).toEqual([mayaId]);

    const badChannel = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?contactable_channel=all_including_dnc`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badChannel.status).toBe(422);

    // 5. include_dnc=false hides portalPersonId (DNC); include_dnc=true shows it
    const noDnc = (await (
      await peopleGet(
        makeRequest(`/api/orgs/${orgASlug}/people?tag_ids=${tagId}`, {
          jar: orgAOrganizer.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      )
    ).json()) as { people: Array<{ person_id: string }> };
    expect(noDnc.people).toEqual([]);

    const withDnc = (await (
      await peopleGet(
        makeRequest(`/api/orgs/${orgASlug}/people?tag_ids=${tagId}&include_dnc=true`, {
          jar: orgAOrganizer.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      )
    ).json()) as { people: Array<{ person_id: string }> };
    expect(withDnc.people.map((p) => p.person_id)).toEqual([portalPersonId]);

    // 6. Cross-org segment_id -> 404; financial segment -> 403 forbidden / mfa_required
    const crossSeg = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?segment_id=${orgBSegmentId}`, {
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(crossSeg.status).toBe(404);

    const orgFinSeg = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?segment_id=${finSegmentId}`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgFinSeg.status).toBe(403);
    expect(((await orgFinSeg.json()) as { code: string }).code).toBe("forbidden");

    const ctAal1FinSeg = await peopleGet(
      makeRequest(`/api/orgs/${orgASlug}/people?segment_id=${finSegmentId}`, {
        jar: orgACallTime.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctAal1FinSeg.status).toBe(403);
    expect(((await ctAal1FinSeg.json()) as { code: string }).code).toBe("mfa_required");
  });

  it("upgrades GET/PATCH /people/[personId] with tags, financial-gated external IDs, suppression, reliability, DNC clear RBAC, and bad_phone reset", async () => {
    const suppEmail = `c153-prof-${randomUUID().slice(0, 6)}@example.com`;
    createdSuppressions.push(suppEmail);
    await admin.from("email_suppressions").insert({
      email: suppEmail,
      reason: "hard_bounce",
    });

    const profPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Prof",
      lastName: "Person",
      email: suppEmail,
      phone: "+15550001111",
      badPhone: true,
      wardPrecinct: "Ward 2",
      referralCode: "refprof001",
      ownerPersonId,
    });

    await admin.from("person_external_ids").insert([
      { org_id: orgAId, person_id: profPersonId, system: "van", external_id: "VAN-PROF-1" },
      { org_id: orgAId, person_id: profPersonId, system: "actblue", external_id: "AB-PROF-1" },
    ]);

    // Organizer GET: sees van (not actblue), live is_email_suppressed=true, referral_url, can_clear_dnc=false
    const orgProfRes = await personGet(
      makeRequest(`/api/orgs/${orgASlug}/people/${profPersonId}`, {
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: profPersonId }) },
    );
    expect(orgProfRes.status).toBe(200);
    const orgProf = (await orgProfRes.json()) as {
      referral_url: string;
      external_ids: Array<{ system: string }>;
      contactability: { is_email_suppressed: boolean; is_contactable_email: boolean; is_contactable_phone: boolean };
      permissions: { can_clear_dnc: boolean };
      owner: { id: string } | null;
      reliability: { attended_count: number; no_show_count: number };
    };
    const expectedBase = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
    expect(orgProf.referral_url).toBe(`${expectedBase}/${orgASlug}?ref=refprof001`);
    expect(orgProf.external_ids.map((e) => e.system)).toEqual(["van"]);
    expect(orgProf.contactability.is_email_suppressed).toBe(true);
    expect(orgProf.contactability.is_contactable_email).toBe(false);
    expect(orgProf.contactability.is_contactable_phone).toBe(false); // bad_phone=true
    expect(orgProf.permissions.can_clear_dnc).toBe(false);
    expect(orgProf.owner?.id).toBe(ownerPersonId);
    expect(orgProf.reliability).toMatchObject({ attended_count: 0, no_show_count: 0 });

    // Admin (aal2) GET sees BOTH van and actblue & can_clear_dnc=true
    const admProf = (await (
      await personGet(
        makeRequest(`/api/orgs/${orgASlug}/people/${profPersonId}`, {
          jar: adminA.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: profPersonId }) },
      )
    ).json()) as {
      external_ids: Array<{ system: string }>;
      permissions: { can_clear_dnc: boolean };
    };
    expect(admProf.external_ids.map((e) => e.system).sort()).toEqual(["actblue", "van"]);
    expect(admProf.permissions.can_clear_dnc).toBe(true);

    // Organizer sets do_not_contact = true (200), cannot clear back to false (403)
    const setDnc = await personPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${profPersonId}`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: {
          first_name: "Prof",
          last_name: "Person",
          phone: "+15550001111",
          do_not_contact: true,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: profPersonId }) },
    );
    expect(setDnc.status).toBe(200);

    const clearDenied = await personPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${profPersonId}`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: {
          first_name: "Prof",
          last_name: "Person",
          phone: "+15550001111",
          do_not_contact: false,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: profPersonId }) },
    );
    expect(clearDenied.status).toBe(403);

    // Admin (aal2) clears do_not_contact, updates phone (auto-resets bad_phone=false), and clears ward/owner
    const admPatch = await personPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${profPersonId}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: {
          first_name: "Prof",
          last_name: "Updated",
          phone: "+15552223333",
          do_not_contact: false,
          ward_precinct: null,
          owner_person_id: null,
          next_action_at: null,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: profPersonId }) },
    );
    expect(admPatch.status).toBe(200);
    const admPatchJson = (await admPatch.json()) as {
      person: {
        do_not_contact: boolean;
        bad_phone: boolean;
        ward_precinct: string | null;
        owner_person_id: string | null;
      };
    };
    expect(admPatchJson.person.do_not_contact).toBe(false);
    expect(admPatchJson.person.bad_phone).toBe(false);
    expect(admPatchJson.person.ward_precinct).toBeNull();
    expect(admPatchJson.person.owner_person_id).toBeNull();

    const { data: logs } = await admin
      .from("audit_log")
      .select("action")
      .eq("org_id", orgAId)
      .eq("target_id", profPersonId)
      .eq("action", "supporter.contactability_updated");
    expect((logs ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("wires fulfilled_on lifecycle on POST/PATCH activities and reflects exact pledged vs fulfilled summary totals", async () => {
    const donorId = await insertPerson({ orgId: orgAId, firstName: "Don", lastName: "Donor" });
    const yesterday = subtractDaysIso(orgToday, 1);
    const tomorrow = subtractDaysIso(orgToday, -1);

    // Future fulfilled_on -> 422
    const futureFul = await activityPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/activities`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          activity_type: "donation_pledge",
          status: "completed",
          occurred_on: yesterday,
          fulfilled_on: tomorrow,
          title: "Future fulfilled",
          amount_cents: 10000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
    );
    expect(futureFul.status).toBe(422);

    // Non-pledge with fulfilled_on -> 422
    const nonPledgeFul = await activityPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/activities`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          activity_type: "yard_sign",
          status: "completed",
          occurred_on: yesterday,
          fulfilled_on: yesterday,
          title: "Bad sign",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
    );
    expect(nonPledgeFul.status).toBe(422);

    // Completed pledge without fulfilled_on defaults to occurred_on
    const pledgeRes = await activityPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/activities`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          activity_type: "donation_pledge",
          status: "completed",
          occurred_on: yesterday,
          title: "Fulfilled Pledge",
          amount_cents: 25000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
    );
    expect(pledgeRes.status).toBe(201);
    const pledge = ((await pledgeRes.json()) as { activity: { id: string; fulfilled_on: string } }).activity;
    expect(pledge.fulfilled_on).toBe(yesterday);

    // Summary reflects fulfilled_total_cents = 25000, pledged_total_cents = 0
    const sum1 = (await (
      await peopleGet(makeRequest(`/api/orgs/${orgASlug}/people`, { jar: adminA.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      })
    ).json()) as {
      summary: { pledged_donors: number; fulfilled_donors: number; pledged_total_cents: number; fulfilled_total_cents: number };
    };
    expect(sum1.summary).toMatchObject({
      pledged_donors: 0,
      fulfilled_donors: 1,
      pledged_total_cents: 0,
      fulfilled_total_cents: 25000,
    });

    // Revert completed -> planned clears fulfilled_on = null and moves total to pledged_total_cents
    const revertRes = await activityPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/activities/${pledge.id}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: {
          status: "planned",
          occurred_on: yesterday,
          title: "Reverted Pledge",
          amount_cents: 25000,
          visibility: "staff_only",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId, activityId: pledge.id }) },
    );
    expect(revertRes.status).toBe(200);
    const reverted = ((await revertRes.json()) as { activity: { fulfilled_on: string | null } }).activity;
    expect(reverted.fulfilled_on).toBeNull();

    const sum2 = (await (
      await peopleGet(makeRequest(`/api/orgs/${orgASlug}/people`, { jar: adminA.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      })
    ).json()) as {
      summary: { pledged_donors: number; fulfilled_donors: number; pledged_total_cents: number; fulfilled_total_cents: number };
    };
    expect(sum2.summary).toMatchObject({
      pledged_donors: 1,
      fulfilled_donors: 0,
      pledged_total_cents: 25000,
      fulfilled_total_cents: 0,
    });
  });

  it("exports all 15 C1.5 columns in people/export.csv with formula neutralization across all strings and keeps /me strictly allowlisted", async () => {
    const csvPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "=1+1",
      lastName: "@evil",
      phone: "+12025550199",
      sourceCode: "-src",
      wardPrecinct: "+ward",
    });
    await admin.from("person_external_ids").insert([
      { org_id: orgAId, person_id: csvPersonId, system: "van", external_id: "=VAN1" },
      { org_id: orgAId, person_id: csvPersonId, system: "actblue", external_id: "+AB1" },
      { org_id: orgAId, person_id: csvPersonId, system: "action_network", external_id: "-AN1" },
      { org_id: orgAId, person_id: csvPersonId, system: "ngp", external_id: "@NGP1" },
    ]);

    const csvRes = await peopleCsvGet(
      makeRequest(`/api/orgs/${orgASlug}/people/export.csv`, { jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    const headerLine = csvText.split("\r\n")[0]!;
    for (const col of [
      "source_code",
      "ward_precinct",
      "pipeline_stage",
      "do_not_call",
      "do_not_contact",
      "bad_email",
      "bad_phone",
      "preferred_contact_method",
      "van_id",
      "actblue_id",
      "action_network_id",
      "ngp_id",
      "attended_count",
      "no_show_count",
      "show_rate",
    ]) {
      expect(headerLine).toContain(col);
    }
    expect(csvText).toContain("'=1+1");
    expect(csvText).toContain("'@evil");
    expect(csvText).toContain("'-src");
    expect(csvText).toContain("'+ward");
    expect(csvText).toContain("'=VAN1");
    expect(csvText).toContain("'+AB1");
    expect(csvText).toContain("'-AN1");
    expect(csvText).toContain("'@NGP1");
    expect(csvText).toContain(",+12025550199,");

    // Organizer cannot access full people CSV
    const orgCsvRes = await peopleCsvGet(
      makeRequest(`/api/orgs/${orgASlug}/people/export.csv`, { jar: orgAOrganizer.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgCsvRes.status).toBe(403);

    // /me non-leakage regression: zero C1.5 internal/staff/tag/external-ID/contactability/attribution fields
    const meRes = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(meRes.status).toBe(200);
    const meText = await meRes.text();
    for (const secret of [
      "SECRET_SOURCE_CODE",
      "SECRET_WARD_9",
      "SECRET_SKILL",
      "SECRET_INTERNAL_NOTES",
      "SECRET_TAG",
      "SECRET_VAN_999",
      "owner_person_id",
      "do_not_contact",
      "do_not_call",
      "bad_email",
      "bad_phone",
      "external_ids",
      "tags",
      "source_code",
      "ward_precinct",
      "unsubscribe_token_hash",
    ]) {
      expect(meText).not.toContain(secret);
    }
  });
});
