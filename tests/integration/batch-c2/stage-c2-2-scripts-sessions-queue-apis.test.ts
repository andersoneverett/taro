import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as scriptDetailRoute from "@/app/api/orgs/[orgSlug]/calling/scripts/[scriptId]/route";
import {
  GET as scriptsGet,
  POST as scriptsPost,
} from "@/app/api/orgs/[orgSlug]/calling/scripts/route";
import { POST as populatePost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/populate/route";
import {
  GET as sessionDetailGet,
  PATCH as sessionDetailPatch,
} from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/route";
import {
  GET as sessionsGet,
  POST as sessionsPost,
} from "@/app/api/orgs/[orgSlug]/calling/sessions/route";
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

describe("Batch C2 Stage C2-2: Scripts, Sessions & Queue Population APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgAId = "";
  let orgASlug = "";
  let orgBId = "";
  let orgBSlug = "";
  let suspId = "";
  let suspSlug = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let organizerA!: { id: string; email: string; jar: CookieJar };
  let callTimeA!: { id: string; email: string; jar: CookieJar };
  let platAdmin!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };

  let orgBScriptId = "";
  let orgBSessionId = "";
  let finSegmentId = "";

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
      email: `${params.firstName.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase(),
      phone: params.phone === undefined ? "+15552223333" : params.phone,
      notes: "",
      do_not_call: params.doNotCall ?? false,
      do_not_call_at: params.doNotCall ? new Date().toISOString() : null,
      do_not_contact: params.doNotContact ?? false,
      do_not_contact_at: params.doNotContact ? new Date().toISOString() : null,
      bad_phone: params.badPhone ?? false,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c22-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c22-b-${randomUUID().slice(0, 8)}`;
    suspSlug = `c22-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C2.2 Org A", slug: orgASlug, timezone: "America/New_York", status: "active" },
        { name: "C2.2 Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" },
        {
          name: "C2.2 Suspended",
          slug: suspSlug,
          timezone: "America/New_York",
          status: "suspended",
          suspended_at: new Date().toISOString(),
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    orgBId = orgs.find((o) => o.slug === orgBSlug)!.id;
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, orgBId, suspId);

    const [aU, oU, ctU, pU, sU] = await Promise.all([
      createUser("c22-adm"),
      createUser("c22-org"),
      createUser("c22-ct"),
      createUser("c22-plat"),
      createUser("c22-sup"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
      { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgBId, user_id: aU.id, role: "admin", can_call_time: false },
    ]);
    await admin.from("platform_admins").insert({ user_id: pU.id });

    const suppPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sup",
      lastName: "Porter",
    });
    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: suppPersonId,
      user_id: sU.id,
    });

    const [aJar, oJar, ctJar, pJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(pU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await Promise.all([enrollAndVerifyTotp(aJar), enrollAndVerifyTotp(pJar)]);

    adminA = { ...aU, jar: aJar };
    organizerA = { ...oU, jar: oJar };
    callTimeA = { ...ctU, jar: ctJar };
    platAdmin = { ...pU, jar: pJar };
    supporterUser = { ...sU, jar: sJar };

    // Seed Org B script/session for cross-org 404 tests
    const bScr = await admin.rpc("create_call_script", {
      p_org_id: orgBId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_script_type: "volunteer_recruitment",
      p_title: "Org B Script",
      p_body: "Org B body",
    });
    orgBScriptId = (bScr.data as { script: { id: string } }).script.id;

    const bSess = await admin.rpc("create_call_session", {
      p_org_id: orgBId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_type: "volunteer_recruitment",
      p_title: "Org B Session",
    });
    orgBSessionId = (bSess.data as { id: string }).id;

    // Seed financial segment in Org A
    const finSeg = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: `C2.2 Donors ${randomUUID().slice(0, 6)}`,
      p_description: "Donor segment",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    finSegmentId = finSeg.data!.id;
  });

  afterAll(async () => {
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("supports archive-only script CRUD and version history without DELETE export", async () => {
    expect("DELETE" in scriptDetailRoute).toBe(false);

    // Malformed JSON -> 400 with no-store
    const badJson = await scriptsPost(
      new NextRequest(`http://localhost:3000/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: organizerA.jar.toHeader(),
          origin: "http://localhost:3000",
        },
        body: "{bad",
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("cache-control")).toBe("no-store");

    // Zod 422 on unknown key
    const badZod = await scriptsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        jar: organizerA.jar,
        json: { script_type: "volunteer_recruitment", title: "T", body: "B", bad: 1 },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badZod.status).toBe(422);
    expect(badZod.headers.get("cache-control")).toBe("no-store");

    // Create v1
    const createRes = await scriptsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          script_type: "volunteer_recruitment",
          title: "Canvass Recruit",
          body: "Version 1 text",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("cache-control")).toBe("no-store");
    const created = (await createRes.json()) as {
      script: { id: string; current_version_number: number };
    };
    expect(created.script.current_version_number).toBe(1);

    // Title-only PATCH keeps v1
    const titlePatch = await scriptDetailRoute.PATCH(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${created.script.id}`, {
        method: "PATCH",
        jar: organizerA.jar,
        json: { title: "Canvass Recruit Updated" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: created.script.id }) },
    );
    expect(titlePatch.status).toBe(200);
    expect(
      ((await titlePatch.json()) as { script: { current_version_number: number } }).script
        .current_version_number,
    ).toBe(1);

    // Body PATCH bumps to v2
    const bodyPatch = await scriptDetailRoute.PATCH(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${created.script.id}`, {
        method: "PATCH",
        jar: organizerA.jar,
        json: { body: "Version 2 text" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: created.script.id }) },
    );
    expect(bodyPatch.status).toBe(200);
    expect(
      ((await bodyPatch.json()) as { script: { current_version_number: number } }).script
        .current_version_number,
    ).toBe(2);

    // Detail GET returns full version history newest first
    const detailRes = await scriptDetailRoute.GET(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${created.script.id}`, {
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: created.script.id }) },
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      versions: Array<{ version_number: number; body: string }>;
    };
    expect(detail.versions.map((v) => v.version_number)).toEqual([2, 1]);

    // Organizer cannot archive
    const orgArch = await scriptDetailRoute.PATCH(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${created.script.id}`, {
        method: "PATCH",
        jar: organizerA.jar,
        json: { status: "archived" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: created.script.id }) },
    );
    expect(orgArch.status).toBe(403);
    expect(orgArch.headers.get("cache-control")).toBe("no-store");

    // Admin (aal2) can archive
    const admArch = await scriptDetailRoute.PATCH(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${created.script.id}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: { status: "archived" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: created.script.id }) },
    );
    expect(admArch.status).toBe(200);
    expect(
      ((await admArch.json()) as { script: { status: string } }).script.status,
    ).toBe("archived");

    // Cross-org GET returns 404
    const crossRes = await scriptDetailRoute.GET(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${orgBScriptId}`, {
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId: orgBScriptId }) },
    );
    expect(crossRes.status).toBe(404);
    expect(crossRes.headers.get("cache-control")).toBe("no-store");
  });

  it("enforces call_time MFA/role isolation, blocks financial segments on volunteer_recruitment, and populates queues accurately", async () => {
    // Admin creates a call_time script + session
    const ctScrRes = await scriptsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        jar: adminA.jar,
        json: { script_type: "call_time", title: "Donor Script", body: "Can you chip in?" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctScrRes.status).toBe(201);
    const ctScriptId = ((await ctScrRes.json()) as { script: { id: string } }).script.id;

    const ctSessRes = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          session_type: "call_time",
          title: "Major Donors",
          script_id: ctScriptId,
          source_segment_id: finSegmentId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctSessRes.status).toBe(201);
    const ctSessionId = ((await ctSessRes.json()) as { session: { id: string } }).session.id;

    // Plain organizer: unfiltered GET omits call_time; explicit call_time returns 403 forbidden
    const orgListScripts = await scriptsGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, { jar: organizerA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgListScripts.status).toBe(200);
    expect(
      ((await orgListScripts.json()) as { scripts: Array<{ script_type: string }> }).scripts.some(
        (s) => s.script_type === "call_time",
      ),
    ).toBe(false);

    const orgExplicitCt = await scriptsGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts?script_type=call_time`, {
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgExplicitCt.status).toBe(403);
    expect(orgExplicitCt.headers.get("cache-control")).toBe("no-store");
    expect(((await orgExplicitCt.json()) as { code: string }).code).toBe("forbidden");

    // can_call_time at aal1 gets 403 mfa_required on explicit call_time reads & writes
    for (const res of [
      await scriptsGet(
        makeRequest(`/api/orgs/${orgASlug}/calling/scripts?script_type=call_time`, {
          jar: callTimeA.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      ),
      await sessionsGet(
        makeRequest(`/api/orgs/${orgASlug}/calling/sessions?session_type=call_time`, {
          jar: callTimeA.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      ),
      await populatePost(
        makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessionId}/populate`, {
          method: "POST",
          jar: callTimeA.jar,
          json: { segment_id: finSegmentId },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessionId }) },
      ),
    ]) {
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(((await res.json()) as { code: string }).code).toBe("mfa_required");
    }

    // Step up can_call_time to aal2 -> call_time succeeds!
    await enrollAndVerifyTotp(callTimeA.jar);
    const ctPopOk = await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessionId}/populate`, {
        method: "POST",
        jar: callTimeA.jar,
        json: { segment_id: finSegmentId },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessionId }) },
    );
    expect(ctPopOk.status).toBe(200);

    // Financial segment rejected on volunteer_recruitment session & populate EVEN FOR admin (aal2)
    const badVolSess = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          session_type: "volunteer_recruitment",
          title: "Leaked Donors",
          source_segment_id: finSegmentId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badVolSess.status).toBe(403);
    expect(badVolSess.headers.get("cache-control")).toBe("no-store");

    const volSessRes = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          session_type: "volunteer_recruitment",
          title: "Weekend Outreach",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(volSessRes.status).toBe(201);
    const volSessionId = ((await volSessRes.json()) as { session: { id: string } }).session.id;

    const badVolPop = await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/populate`, {
        method: "POST",
        jar: adminA.jar,
        json: { segment_id: finSegmentId },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(badVolPop.status).toBe(403);

    // Queue populate returns exact counts
    const [pOk, pDnc, pBad, pNo] = await Promise.all([
      insertPerson({ orgId: orgAId, firstName: "Ok", lastName: "Lead" }),
      insertPerson({ orgId: orgAId, firstName: "Dnc", lastName: "Lead", doNotCall: true }),
      insertPerson({ orgId: orgAId, firstName: "Bad", lastName: "Lead", badPhone: true }),
      insertPerson({ orgId: orgAId, firstName: "No", lastName: "Lead", phone: null }),
    ]);

    const popRes = await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/populate`, {
        method: "POST",
        jar: organizerA.jar,
        json: { person_ids: [pOk, pDnc, pBad, pNo] },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(popRes.status).toBe(200);
    expect(await popRes.json()).toEqual({
      added: 1,
      skipped_already_queued: 0,
      skipped_dnc: 1,
      skipped_bad_phone: 1,
      skipped_no_phone: 1,
      remaining_eligible: 0,
    });

    // GET session detail includes summary
    const detRes = await sessionDetailGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}`, {
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(detRes.status).toBe(200);
    const detJson = (await detRes.json()) as {
      summary: { queue: { pending: number; total: number } };
    };
    expect(detJson.summary.queue.pending).toBe(1);
    expect(detJson.summary.queue.total).toBe(1);

    // Supporter denied, platform_admin read-only, suspended-org write blocked, cross-org 404
    const supRes = await sessionsGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(supRes.status).toBe(403);
    expect(supRes.headers.get("cache-control")).toBe("no-store");

    const platRead = await sessionDetailGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}`, {
        jar: platAdmin.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(platRead.status).toBe(200);

    const platWrite = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: platAdmin.jar,
        json: { session_type: "volunteer_recruitment", title: "Plat Blocked" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(platWrite.status).toBe(403);

    const suspWrite = await scriptsPost(
      makeRequest(`/api/orgs/${suspSlug}/calling/scripts`, {
        method: "POST",
        jar: adminA.jar,
        json: { script_type: "volunteer_recruitment", title: "Susp", body: "Blocked" },
      }),
      { params: Promise.resolve({ orgSlug: suspSlug }) },
    );
    expect(suspWrite.status).toBe(403);
    expect(suspWrite.headers.get("cache-control")).toBe("no-store");

    const crossSess = await sessionDetailPatch(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${orgBSessionId}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: { status: "paused" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: orgBSessionId }) },
    );
    expect(crossSess.status).toBe(404);
    expect(crossSess.headers.get("cache-control")).toBe("no-store");
  });
});
