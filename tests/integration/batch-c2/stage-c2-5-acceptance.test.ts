import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as heartbeatPost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/heartbeat/route";
import { POST as resultPost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/result/route";
import {
  GET as scriptsGet,
  POST as scriptsPost,
} from "@/app/api/orgs/[orgSlug]/calling/scripts/route";
import { PATCH as scriptPatch } from "@/app/api/orgs/[orgSlug]/calling/scripts/[scriptId]/route";
import { POST as claimPost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/claim/route";
import { POST as populatePost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/populate/route";
import {
  GET as sessionsGet,
  POST as sessionsPost,
} from "@/app/api/orgs/[orgSlug]/calling/sessions/route";
import {
  DELETE as debriefDelete,
  PATCH as debriefPatch,
} from "@/app/api/orgs/[orgSlug]/debriefs/[debriefId]/route";
import { POST as debriefsPost } from "@/app/api/orgs/[orgSlug]/debriefs/route";
import { GET as personGet } from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { POST as segmentsPost } from "@/app/api/orgs/[orgSlug]/segments/route";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { processDueWeeklyDigests } from "@/lib/email/weekly-digest";
import { resetServerEnvCache } from "@/lib/env";
import * as supabaseServer from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { createAuthClient, TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C2 Stage C2-5: Final Acceptance & Full Regression Suite", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgAId = "";
  let orgASlug = "";
  let orgToday = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let org1!: { id: string; email: string; jar: CookieJar };
  let org2!: { id: string; email: string; jar: CookieJar };
  let ctUser!: { id: string; email: string; jar: CookieJar };
  let supporter!: { id: string; email: string; jar: CookieJar };

  let targetEventId = "";
  let openShiftId = "";
  let fullShiftId = "";
  let volSessionId = "";

  async function createUser(prefix: string) {
    const email =
      `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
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
    wardPrecinct?: string | null;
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
      phone: params.phone === undefined ? "(555) 444-5555" : params.phone,
      ward_precinct: params.wardPrecinct ?? null,
      notes: "",
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c25-a-${randomUUID().slice(0, 8)}`;
    orgToday = formatOrgLocalDate(new Date(), "America/New_York");

    const { data: org, error: orgErr } = await admin
      .from("orgs")
      .insert({
        name: "C2.5 Acceptance Org",
        slug: orgASlug,
        timezone: "America/New_York",
        status: "active",
        external_donate_url: "https://secure.example.com/donate/c25",
      })
      .select("id")
      .single();
    if (orgErr || !org) throw orgErr ?? new Error("org insert failed");
    orgAId = org.id;
    createdOrgIds.push(orgAId);

    const { error: settingsErr } = await admin
      .from("org_private_settings")
      .insert({
        org_id: orgAId,
        contact_email: "coord@example.com",
        weekly_digest_enabled: true,
      });
    if (settingsErr) throw settingsErr;

    const [aU, o1U, o2U, ctU, sU] = await Promise.all([
      createUser("c25-adm"),
      createUser("c25-org1"),
      createUser("c25-org2"),
      createUser("c25-ct"),
      createUser("c25-sup"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: o1U.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: o2U.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
    ]);

    const suppPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sup",
      lastName: "Porter",
      email: sU.email,
    });
    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: suppPersonId,
      user_id: sU.id,
    });

    const [aJar, o1Jar, o2Jar, ctJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(o1U.email),
      signInUserViaMagicLink(o2U.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await Promise.all([enrollAndVerifyTotp(aJar), enrollAndVerifyTotp(ctJar)]);

    adminA = { ...aU, jar: aJar };
    org1 = { ...o1U, jar: o1Jar };
    org2 = { ...o2U, jar: o2Jar };
    ctUser = { ...ctU, jar: ctJar };
    supporter = { ...sU, jar: sJar };

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C2.5 Canvass Launch",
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

    const fillerId = await insertPerson({
      orgId: orgAId,
      firstName: "Full",
      lastName: "Seat",
    });
    await admin.from("rsvps").insert({
      org_id: orgAId,
      event_id: targetEventId,
      shift_id: fullShiftId,
      person_id: fillerId,
      status: "confirmed",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id).catch(() => {});
    }
  });

  it("Journey 1: Volunteer Recruitment end-to-end (versioned script -> segment -> claim -> heartbeat -> inline RSVP + outbox + outreach_touch; excluded from Win Plan totals)", async () => {
    const scrCreate = await scriptsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        jar: org1.jar,
        json: {
          script_type: "volunteer_recruitment",
          title: "C2.5 Recruit Script",
          body: "v1 opening",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(scrCreate.status).toBe(201);
    const scriptId = (
      (await scrCreate.json()) as { script: { id: string } }
    ).script.id;

    const scrPatch = await scriptPatch(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts/${scriptId}`, {
        method: "PATCH",
        jar: org1.jar,
        json: { body: "v2 opening — join our Ward 7 canvass!" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, scriptId }) },
    );
    expect(scrPatch.status).toBe(200);
    const v2Id = (
      (await scrPatch.json()) as { current_version: { id: string } }
    ).current_version.id;

    const segRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: org1.jar,
        json: {
          name: `Ward 7 Recruit ${randomUUID().slice(0, 6)}`,
          filter_spec: { ward_precinct: "Ward 7" },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(segRes.status).toBe(201);
    const segId = ((await segRes.json()) as { segment: { id: string } }).segment.id;

    const pVol1 = await insertPerson({
      orgId: orgAId,
      firstName: "Vera",
      lastName: "WardSeven",
      phone: "(555) 800-1111 x7",
      wardPrecinct: "Ward 7",
    });

    const sessRes = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: org1.jar,
        json: {
          session_type: "volunteer_recruitment",
          title: "C2.5 Ward 7 Session",
          script_id: scriptId,
          source_segment_id: segId,
          target_event_id: targetEventId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(sessRes.status).toBe(201);
    volSessionId = ((await sessRes.json()) as { session: { id: string } }).session.id;

    const popRes = await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/populate`, {
        method: "POST",
        jar: org1.jar,
        json: { segment_id: segId },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(popRes.status).toBe(200);
    expect(((await popRes.json()) as { added: number }).added).toBe(1);

    const claimRes = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    expect(claimRes.status).toBe(200);
    const claimJson = (await claimRes.json()) as {
      item: { id: string };
      person: { id: string; tel_href: string | null };
      script: { current_version: { body: string } };
      available_shifts: Array<{ id: string; remaining_spots: number | null }>;
    };
    expect(claimJson.person.id).toBe(pVol1);
    expect(claimJson.person.tel_href).toBe("tel:+15558001111");
    expect(claimJson.script.current_version.body).toContain("v2 opening");
    expect(
      claimJson.available_shifts.find((s) => s.id === openShiftId)
        ?.remaining_spots,
    ).toBe(5);

    const hbRes = await heartbeatPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${claimJson.item.id}/heartbeat`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: claimJson.item.id }) },
    );
    expect(hbRes.status).toBe(200);

    const resendCalls: string[] = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://api.resend.com/emails") {
          resendCalls.push(url);
          return new Response(JSON.stringify({ id: `re_j1_${randomUUID()}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const saveRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${claimJson.item.id}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: `j1-${randomUUID()}`,
          disposition: "answered_positive",
          notes: "Booked via recruitment call",
          rsvp_shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: claimJson.item.id }) },
    );
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as {
      status: string;
      outbox_id: string | null;
      result: { script_version_id: string };
    };
    expect(saveJson.status).toBe("recorded");
    expect(saveJson.outbox_id).not.toBeNull();
    expect(saveJson.result.script_version_id).toBe(v2Id);
    expect(resendCalls).toHaveLength(1);

    const [rsvpCheck, tokenCheck, outboxCheck, actCheck, wpAgg] =
      await Promise.all([
        admin
          .from("rsvps")
          .select("status")
          .eq("shift_id", openShiftId)
          .eq("person_id", pVol1)
          .single(),
        admin
          .from("event_manage_tokens")
          .select("id")
          .eq("event_id", targetEventId)
          .eq("person_id", pVol1),
        admin
          .from("email_outbox")
          .select("status")
          .eq("id", saveJson.outbox_id!)
          .single(),
        admin
          .from("supporter_activities")
          .select("activity_type, status, visibility")
          .eq("org_id", orgAId)
          .eq("person_id", pVol1),
        admin.rpc("get_win_plan_aggregates", {
          p_org_id: orgAId,
          p_actor_user_id: adminA.id,
        }),
      ]);

    expect(rsvpCheck.data?.status).toBe("confirmed");
    expect(tokenCheck.data?.length).toBeGreaterThanOrEqual(1);
    expect(outboxCheck.data?.status).toBe("sent");
    expect(actCheck.data).toEqual([
      {
        activity_type: "outreach_touch",
        status: "completed",
        visibility: "staff_only",
      },
    ]);

    const totals = (
      wpAgg.data as {
        totals: { attempts: number; contacts: number; support_ids: number };
      }
    ).totals;
    expect(totals.attempts).toBe(0);
    expect(totals.contacts).toBe(0);
    expect(totals.support_ids).toBe(0);
  });

  it("Journey 2: shift_full preserves caller lease and idempotency replays duplicate / conflicts on mismatch", async () => {
    const pVol2 = await insertPerson({
      orgId: orgAId,
      firstName: "Ben",
      lastName: "ShiftFull",
    });

    await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/populate`, {
        method: "POST",
        jar: org1.jar,
        json: { person_ids: [pVol2] },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );

    const claimRes = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: volSessionId }) },
    );
    const itemId = ((await claimRes.json()) as { item: { id: string } }).item.id;

    // Attempt full shift -> 409 shift_full, lease preserved, 0 call_results
    const fullRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${itemId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: `j2-full-${randomUUID()}`,
          disposition: "answered_positive",
          rsvp_shift_id: fullShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: itemId }) },
    );
    expect(fullRes.status).toBe(409);
    expect(((await fullRes.json()) as { code: string }).code).toBe("shift_full");

    const { data: qAfterFull } = await admin
      .from("call_queue_items")
      .select("status, leased_by")
      .eq("id", itemId)
      .single();
    expect(qAfterFull).toEqual({ status: "leased", leased_by: org1.id });

    const { data: resAfterFull } = await admin
      .from("call_results")
      .select("id")
      .eq("queue_item_id", itemId);
    expect(resAfterFull ?? []).toHaveLength(0);

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://api.resend.com/emails") {
          return new Response(JSON.stringify({ id: `re_j2_${randomUUID()}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const retryKey = `j2-ok-${randomUUID()}`;
    const okRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${itemId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: retryKey,
          disposition: "answered_positive",
          rsvp_shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: itemId }) },
    );
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as { status: string }).status).toBe("recorded");

    const dupRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${itemId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: retryKey,
          disposition: "answered_positive",
          rsvp_shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: itemId }) },
    );
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { status: string }).status).toBe("duplicate");

    const { data: rowsCount } = await admin
      .from("call_results")
      .select("id")
      .eq("queue_item_id", itemId);
    expect(rowsCount ?? []).toHaveLength(1);

    const conflictRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${itemId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: retryKey,
          disposition: "answered_declined",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: itemId }) },
    );
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { code: string }).code).toBe(
      "idempotency_conflict",
    );
  });

  it("Journey 3: enforces Candidate Call Time financial isolation, mid-call revocation, and PostgREST denial", async () => {
    const pDonor = await insertPerson({
      orgId: orgAId,
      firstName: "Diana",
      lastName: "Donor",
    });

    await admin.from("supporter_activities").insert({
      org_id: orgAId,
      person_id: pDonor,
      activity_type: "donation_pledge",
      status: "planned",
      occurred_on: orgToday,
      title: "Prior Pledge",
      notes: "",
      amount_cents: 10000,
      visibility: "staff_only",
      created_by: adminA.id,
    });

    const finSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          name: `C2.5 Donors ${randomUUID().slice(0, 6)}`,
          filter_spec: { activity_type: "donation_pledge" },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(finSegRes.status).toBe(201);
    const finSegId = (
      (await finSegRes.json()) as { segment: { id: string } }
    ).segment.id;

    // Blocked on volunteer_recruitment even for admin (aal2)
    expect(
      (
        await sessionsPost(
          makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
            method: "POST",
            jar: adminA.jar,
            json: {
              session_type: "volunteer_recruitment",
              title: "Blocked Vol",
              source_segment_id: finSegId,
            },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await populatePost(
          makeRequest(
            `/api/orgs/${orgASlug}/calling/sessions/${volSessionId}/populate`,
            {
              method: "POST",
              jar: adminA.jar,
              json: { segment_id: finSegId },
            },
          ),
          {
            params: Promise.resolve({
              orgSlug: orgASlug,
              sessionId: volSessionId,
            }),
          },
        )
      ).status,
    ).toBe(403);

    const ctScrRes = await scriptsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          script_type: "call_time",
          title: "C2.5 CT Script",
          body: "Can you pledge $450?",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctScrRes.status).toBe(201);
    const ctScriptId = (
      (await ctScrRes.json()) as { script: { id: string } }
    ).script.id;

    const ctSessRes = await sessionsPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          session_type: "call_time",
          title: "C2.5 Call Time",
          script_id: ctScriptId,
          source_segment_id: finSegId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctSessRes.status).toBe(201);
    const ctSessId = (
      (await ctSessRes.json()) as { session: { id: string } }
    ).session.id;

    await populatePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessId}/populate`, {
        method: "POST",
        jar: ctUser.jar,
        json: { segment_id: finSegId },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessId }) },
    );

    const ctClaim = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessId}/claim`, {
        method: "POST",
        jar: ctUser.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessId }) },
    );
    expect(ctClaim.status).toBe(200);
    const ctItemId = ((await ctClaim.json()) as { item: { id: string } }).item.id;

    // Revoke can_call_time mid-call -> save returns 403
    await admin
      .from("memberships")
      .update({ can_call_time: false })
      .eq("org_id", orgAId)
      .eq("user_id", ctUser.id);
    const revRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${ctItemId}/result`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          idempotency_key: `j3-rev-${randomUUID()}`,
          disposition: "answered_positive",
          pledge_amount_cents: 45000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: ctItemId }) },
    );
    expect(revRes.status).toBe(403);

    // Restore -> saves donation_pledge and zero outreach_touch
    await admin
      .from("memberships")
      .update({ can_call_time: true })
      .eq("org_id", orgAId)
      .eq("user_id", ctUser.id);
    const okCtRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${ctItemId}/result`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          idempotency_key: `j3-ok-${randomUUID()}`,
          disposition: "answered_positive",
          pledge_amount_cents: 45000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: ctItemId }) },
    );
    expect(okCtRes.status).toBe(200);

    const { data: donorActs } = await admin
      .from("supporter_activities")
      .select("activity_type, status, amount_cents, visibility")
      .eq("org_id", orgAId)
      .eq("person_id", pDonor);
    expect(
      donorActs?.some((a) => a.activity_type === "outreach_touch"),
    ).toBe(false);
    expect(
      donorActs?.some(
        (a) =>
          a.activity_type === "donation_pledge" &&
          a.status === "planned" &&
          a.amount_cents === 45000 &&
          a.visibility === "staff_only",
      ),
    ).toBe(true);

    // Plain organizer sees zero call_time rows via API
    const orgScr = await scriptsGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/scripts`, { jar: org1.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(
      ((await orgScr.json()) as { scripts: Array<{ script_type: string }> })
        .scripts.some((s) => s.script_type === "call_time"),
    ).toBe(false);

    const orgSess = await sessionsGet(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, { jar: org1.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(
      ((await orgSess.json()) as { sessions: Array<{ session_type: string }> })
        .sessions.some((s) => s.session_type === "call_time"),
    ).toBe(false);

    const orgProf = await personGet(
      makeRequest(`/api/orgs/${orgASlug}/people/${pDonor}`, { jar: org1.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: pDonor }) },
    );
    expect(
      (
        (await orgProf.json()) as {
          activities: Array<{ activity_type: string }>;
        }
      ).activities.some((a) => a.activity_type === "donation_pledge"),
    ).toBe(false);

    // Supporter gets 403 on calling APIs & 0 rows via direct PostgREST on all 6 C2 tables
    expect(
      (
        await sessionsGet(
          makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
            jar: supporter.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        )
      ).status,
    ).toBe(403);

    const suppClient = createAuthClient({
      userId: supporter.id,
      aal: "aal2",
      email: supporter.email,
    });
    const orgClient = createAuthClient({
      userId: org1.id,
      aal: "aal1",
      email: org1.email,
    });

    for (const table of [
      "call_scripts",
      "call_script_versions",
      "call_sessions",
      "call_queue_items",
      "call_results",
      "shift_debriefs",
    ] as const) {
      const suppRows = await suppClient
        .from(table)
        .select("id")
        .eq("org_id", orgAId);
      expect(suppRows.data ?? []).toHaveLength(0);
    }

    for (const table of ["call_scripts", "call_script_versions"] as const) {
      const rows = await orgClient
        .from(table)
        .select("script_type")
        .eq("org_id", orgAId);
      expect(rows.data?.every((r) => r.script_type !== "call_time")).toBe(true);
    }
    for (const table of [
      "call_sessions",
      "call_queue_items",
      "call_results",
    ] as const) {
      const rows = await orgClient
        .from(table)
        .select("session_type")
        .eq("org_id", orgAId);
      expect(rows.data?.every((r) => r.session_type !== "call_time")).toBe(true);
    }
  });

  it("Journey 4: enforces cross-session single-lease guard, auth.users deletion lease release, and org-wide DNC cascade", async () => {
    const pGuard = await insertPerson({
      orgId: orgAId,
      firstName: "Gabe",
      lastName: "Guard",
    });

    const sA = (
      (
        await (
          await sessionsPost(
            makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
              method: "POST",
              jar: org1.jar,
              json: { session_type: "volunteer_recruitment", title: "Guard A" },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).json()
      ) as { session: { id: string } }
    ).session.id;

    const sB = (
      (
        await (
          await sessionsPost(
            makeRequest(`/api/orgs/${orgASlug}/calling/sessions`, {
              method: "POST",
              jar: org2.jar,
              json: { session_type: "volunteer_recruitment", title: "Guard B" },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).json()
      ) as { session: { id: string } }
    ).session.id;

    await Promise.all([
      populatePost(
        makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sA}/populate`, {
          method: "POST",
          jar: org1.jar,
          json: { person_ids: [pGuard] },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sA }) },
      ),
      populatePost(
        makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sB}/populate`, {
          method: "POST",
          jar: org2.jar,
          json: { person_ids: [pGuard] },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sB }) },
      ),
    ]);

    const tmpUser = await createUser("c25-tmp");
    await admin.from("memberships").insert({
      org_id: orgAId,
      user_id: tmpUser.id,
      role: "organizer",
      can_call_time: false,
    });
    const tmpJar = await signInUserViaMagicLink(tmpUser.email);

    const claimA = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sA}/claim`, {
        method: "POST",
        jar: tmpJar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sA }) },
    );
    const itemAId = ((await claimA.json()) as { item: { id: string } }).item.id;

    // Cross-session single-lease guard
    const claimB = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sB}/claim`, {
        method: "POST",
        jar: org2.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sB }) },
    );
    expect(((await claimB.json()) as { item: null }).item).toBeNull();

    // Deleting auth.users releases active lease cleanly
    const delUser = await admin.auth.admin.deleteUser(tmpUser.id);
    expect(delUser.error).toBeNull();

    const { data: releasedRow } = await admin
      .from("call_queue_items")
      .select("status, leased_by, lease_expires_at")
      .eq("id", itemAId)
      .single();
    expect(releasedRow).toEqual({
      status: "pending",
      leased_by: null,
      lease_expires_at: null,
    });

    // Reclaim & record do_not_call -> cascades to both sA and sB
    const reclaimA = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sA}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sA }) },
    );
    const reclaimId = ((await reclaimA.json()) as { item: { id: string } }).item
      .id;

    const dncRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${reclaimId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: `j4-dnc-${randomUUID()}`,
          disposition: "do_not_call",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: reclaimId }) },
    );
    expect(dncRes.status).toBe(200);

    const [{ data: pRow }, { data: qRows }] = await Promise.all([
      admin.from("people").select("do_not_call").eq("id", pGuard).single(),
      admin
        .from("call_queue_items")
        .select("session_id, status")
        .eq("org_id", orgAId)
        .eq("person_id", pGuard)
        .in("session_id", [sA, sB]),
    ]);
    expect(pRow?.do_not_call).toBe(true);
    expect(qRows?.every((r) => r.status === "dnc_suppressed")).toBe(true);
  });

  it("Journey 5: enforces shift debrief RBAC and delivers zero-PII upgraded Weekly Coordinator Digest via processDueWeeklyDigests", async () => {
    const createRes = await debriefsPost(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, {
        method: "POST",
        jar: org1.jar,
        json: {
          debrief_date: orgToday,
          turnout_vibe: "strong",
          issue_tags: ["housing", "education_schools"],
          issue_notes: "SENTINEL_ISSUE_C25",
          turf_blockers: "SENTINEL_BLOCKER_C25",
          standout_volunteers: "SENTINEL_STANDOUT_C25",
          general_notes: "SENTINEL_GENERAL_C25",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(createRes.status).toBe(201);
    const debriefId = (
      (await createRes.json()) as { debrief: { id: string } }
    ).debrief.id;

    // Organizer 2 blocked from editing; Organizer 1 edits own and blocked from deleting
    expect(
      (
        await debriefPatch(
          makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
            method: "PATCH",
            jar: org2.jar,
            json: { debrief_date: orgToday, turnout_vibe: "tough" },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await debriefPatch(
          makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
            method: "PATCH",
            jar: org1.jar,
            json: {
              debrief_date: orgToday,
              turnout_vibe: "strong",
              issue_tags: ["housing", "education_schools"],
              issue_notes: "SENTINEL_ISSUE_C25",
              turf_blockers: "SENTINEL_BLOCKER_C25",
              standout_volunteers: "SENTINEL_STANDOUT_C25",
              general_notes: "SENTINEL_GENERAL_C25",
            },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await debriefDelete(
          makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
            method: "DELETE",
            jar: org1.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
        )
      ).status,
    ).toBe(403);

    // Admin (aal2) can edit
    expect(
      (
        await debriefPatch(
          makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
            method: "PATCH",
            jar: adminA.jar,
            json: {
              debrief_date: orgToday,
              turnout_vibe: "strong",
              issue_tags: ["housing", "education_schools"],
              issue_notes: "SENTINEL_ISSUE_C25",
              turf_blockers: "SENTINEL_BLOCKER_C25",
              standout_volunteers: "SENTINEL_STANDOUT_C25",
              general_notes: "SENTINEL_GENERAL_C25",
            },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
        )
      ).status,
    ).toBe(200);

    // Seed claimed weekly_digest_sends row and run processDueWeeklyDigests
    const lease = new Date(Date.now() + 300_000).toISOString();
    const { data: digestRow, error: digErr } = await admin
      .from("weekly_digest_sends")
      .insert({
        org_id: orgAId,
        iso_week: "2026-W52",
        status: "claimed",
        attempt_count: 1,
        claim_expires_at: lease,
      })
      .select("id, org_id, iso_week, attempt_count, claim_expires_at, rendered_payload, payload_frozen_at")
      .single();
    if (digErr || !digestRow) throw digErr;

    let capturedBody = "";
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://api.resend.com/emails") {
          capturedBody = String(init?.body ?? "");
          return new Response(JSON.stringify({ id: `re_dig_${randomUUID()}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const wrappedClient = new Proxy(admin, {
      get(target, prop, receiver) {
        if (prop === "rpc") {
          return async (fn: string, args?: Record<string, unknown>) => {
            if (fn === "claim_due_weekly_digests") {
              return { data: [digestRow], error: null };
            }
            return target.rpc(fn as never, args as never);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    vi.spyOn(supabaseServer, "createSupabaseAdminClient").mockReturnValue(
      wrappedClient,
    );

    const summary = await processDueWeeklyDigests(5, { throttleMs: 0 });
    expect(summary.sent).toBe(1);

    const { data: afterDigest } = await admin
      .from("weekly_digest_sends")
      .select("status")
      .eq("id", digestRow.id)
      .single();
    expect(afterDigest?.status).toBe("sent");

    const parsedEmail = JSON.parse(capturedBody) as {
      html: string;
      text: string;
    };
    expect(parsedEmail.html).toContain("Last 7 Days Volunteer Recruitment Calls");
    expect(parsedEmail.html).toContain("Last 7 Days Shift Debriefs");
    expect(parsedEmail.html).toContain("Education &amp; Schools");
    expect(parsedEmail.html).toContain("Housing");
    expect(parsedEmail.text).toContain("Shifts Booked: 2");

    for (const secret of [
      "SENTINEL_ISSUE_C25",
      "SENTINEL_BLOCKER_C25",
      "SENTINEL_STANDOUT_C25",
      "SENTINEL_GENERAL_C25",
      "45000",
      "$450",
    ]) {
      expect(parsedEmail.html).not.toContain(secret);
      expect(parsedEmail.text).not.toContain(secret);
    }

    vi.restoreAllMocks();
    // Admin (aal2) can delete debrief
    expect(
      (
        await debriefDelete(
          makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
            method: "DELETE",
            jar: adminA.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
        )
      ).status,
    ).toBe(200);
  });
});
