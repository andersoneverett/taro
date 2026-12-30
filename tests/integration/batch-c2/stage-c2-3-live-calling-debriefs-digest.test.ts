import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as heartbeatPost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/heartbeat/route";
import { POST as releasePost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/release/route";
import { POST as resultPost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/result/route";
import { POST as claimPost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/claim/route";
import {
  DELETE as debriefDelete,
  PATCH as debriefPatch,
} from "@/app/api/orgs/[orgSlug]/debriefs/[debriefId]/route";
import {
  GET as debriefsGet,
  POST as debriefsPost,
} from "@/app/api/orgs/[orgSlug]/debriefs/route";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import {
  renderWeeklyDigestEmail,
  type DigestStatsPayload,
} from "@/lib/email/weekly-digest";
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

const originalFetch = globalThis.fetch;

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C2 Stage C2-3: Live Calling, Shift Debriefs & Weekly Digest APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgAId = "";
  let orgASlug = "";
  let suspId = "";
  let suspSlug = "";
  let orgToday = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let org1!: { id: string; email: string; jar: CookieJar };
  let org2!: { id: string; email: string; jar: CookieJar };
  let ctUser!: { id: string; email: string; jar: CookieJar };
  let platAdmin!: { id: string; email: string; jar: CookieJar };
  let supporter!: { id: string; email: string; jar: CookieJar };

  let targetEventId = "";
  let openShiftId = "";
  let fullShiftId = "";
  let volScriptId = "";
  let ctScriptId = "";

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
    email?: string;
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
      phone: params.phone === undefined ? "(555) 333-4444 x12" : params.phone,
      notes: "",
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c23-a-${randomUUID().slice(0, 8)}`;
    suspSlug = `c23-s-${randomUUID().slice(0, 8)}`;
    orgToday = formatOrgLocalDate(new Date(), "America/New_York");

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        {
          name: "C2.3 Org A",
          slug: orgASlug,
          timezone: "America/New_York",
          status: "active",
          external_donate_url: "https://secure.example.com/donate/c23",
        },
        {
          name: "C2.3 Suspended",
          slug: suspSlug,
          timezone: "America/New_York",
          status: "suspended",
          suspended_at: new Date().toISOString(),
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, suspId);

    const [aU, o1U, o2U, ctU, pU, sU] = await Promise.all([
      createUser("c23-adm"),
      createUser("c23-org1"),
      createUser("c23-org2"),
      createUser("c23-ct"),
      createUser("c23-plat"),
      createUser("c23-sup"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: o1U.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: o2U.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
      { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
    ]);
    await admin.from("platform_admins").insert({ user_id: pU.id });

    const suppPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Sup",
      lastName: "One",
      email: sU.email,
    });
    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: suppPersonId,
      user_id: sU.id,
    });

    const [aJar, o1Jar, o2Jar, ctJar, pJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(o1U.email),
      signInUserViaMagicLink(o2U.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(pU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await Promise.all([enrollAndVerifyTotp(aJar), enrollAndVerifyTotp(pJar)]);

    adminA = { ...aU, jar: aJar };
    org1 = { ...o1U, jar: o1Jar };
    org2 = { ...o2U, jar: o2Jar };
    ctUser = { ...ctU, jar: ctJar };
    platAdmin = { ...pU, jar: pJar };
    supporter = { ...sU, jar: sJar };

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C2.3 Recruit Event",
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
          capacity: 3,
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
    openShiftId = shifts!.find((s) => s.capacity === 3)!.id;
    fullShiftId = shifts!.find((s) => s.capacity === 1)!.id;

    const fillerId = await insertPerson({
      orgId: orgAId,
      firstName: "Fill",
      lastName: "Seat",
    });
    await admin.from("rsvps").insert({
      org_id: orgAId,
      event_id: targetEventId,
      shift_id: fullShiftId,
      person_id: fillerId,
      status: "confirmed",
    });

    volScriptId = (
      (
        await admin.rpc("create_call_script", {
          p_org_id: orgAId,
          p_actor_user_id: org1.id,
          p_actor_aal: "aal1",
          p_script_type: "volunteer_recruitment",
          p_title: "C2.3 Vol Script",
          p_body: "Join us on Saturday!",
        })
      ).data as { script: { id: string } }
    ).script.id;

    ctScriptId = (
      (
        await admin.rpc("create_call_script", {
          p_org_id: orgAId,
          p_actor_user_id: adminA.id,
          p_actor_aal: "aal2",
          p_script_type: "call_time",
          p_title: "C2.3 CT Script",
          p_body: "Will you pledge $100?",
        })
      ).data as { script: { id: string } }
    ).script.id;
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
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("handles claim, sticky reload, org-wide single-lease guard, heartbeat, release, idempotent result, inline RSVP + shift_full lease preservation, and DNC cascade", async () => {
    const pLead = await insertPerson({
      orgId: orgAId,
      firstName: "Lena",
      lastName: "Lead",
      phone: "(555) 777-8888 ext 9",
    });
    const pDnc = await insertPerson({
      orgId: orgAId,
      firstName: "Dana",
      lastName: "Dnc",
    });

    const sess1 = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: org1.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "C2.3 Live Session 1",
          p_script_id: volScriptId,
          p_target_event_id: targetEventId,
        })
      ).data as { id: string }
    ).id;
    const sess2 = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: org2.id,
          p_actor_aal: "aal1",
          p_session_type: "volunteer_recruitment",
          p_title: "C2.3 Live Session 2",
        })
      ).data as { id: string }
    ).id;

    // Populate sequentially so pLead has a strictly earlier created_at than pDnc
    // (claim_next_call_queue_item orders by attempt_count ASC, created_at ASC, id ASC).
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: org1.id,
      p_actor_aal: "aal1",
      p_session_id: sess1,
      p_person_ids: [pLead],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: org1.id,
      p_actor_aal: "aal1",
      p_session_id: sess1,
      p_person_ids: [pDnc],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: org2.id,
      p_actor_aal: "aal1",
      p_session_id: sess2,
      p_person_ids: [pLead],
    });
    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: org2.id,
      p_actor_aal: "aal1",
      p_session_id: sess2,
      p_person_ids: [pDnc],
    });

    // Claim in sess1 -> returns enriched safe person, tel_href, script, available_shifts
    const c1 = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sess1}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sess1 }) },
    );
    expect(c1.status).toBe(200);
    expect(c1.headers.get("cache-control")).toBe("no-store");
    const c1Json = (await c1.json()) as {
      item: { id: string; person_id: string };
      person: { id: string; tel_href: string | null };
      script: { current_version: { body: string } };
      available_shifts: Array<{ id: string; remaining_spots: number; already_rsvped: boolean }>;
    };
    expect(c1Json.person.id).toBe(pLead);
    expect(c1Json.person.tel_href).toBe("tel:+15557778888");
    expect(JSON.stringify(c1Json)).not.toContain("unsubscribe_token_hash");
    expect(c1Json.script.current_version.body).toBe("Join us on Saturday!");
    expect(c1Json.available_shifts.find((s) => s.id === openShiftId)?.remaining_spots).toBe(3);

    // Sticky reload returns same item
    const sticky = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sess1}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sess1 }) },
    );
    expect(((await sticky.json()) as { item: { id: string } }).item.id).toBe(c1Json.item.id);

    // Org-wide single-lease guard: org2 claiming in sess2 skips pLead and gets pDnc
    const c2 = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sess2}/claim`, {
        method: "POST",
        jar: org2.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sess2 }) },
    );
    expect(((await c2.json()) as { person: { id: string } }).person.id).toBe(pDnc);

    // Heartbeat ok for holder, 409 lease_lost for non-holder
    const hbOk = await heartbeatPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/heartbeat`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(hbOk.status).toBe(200);
    expect(hbOk.headers.get("cache-control")).toBe("no-store");

    const hbBad = await heartbeatPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/heartbeat`, {
        method: "POST",
        jar: org2.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(hbBad.status).toBe(409);
    expect(((await hbBad.json()) as { code: string }).code).toBe("lease_lost");

    // Inline shift RSVP on full shift -> 409 shift_full & preserves caller lease
    const fullRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: `r-full-${randomUUID()}`,
          disposition: "answered_positive",
          rsvp_shift_id: fullShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(fullRes.status).toBe(409);
    expect(((await fullRes.json()) as { code: string }).code).toBe("shift_full");

    // Mock Resend to verify best-effort outbox drain on inline shift RSVP
    const resendCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.resend.com/emails") {
        resendCalls.push(url);
        return new Response(JSON.stringify({ id: `re_c23_${randomUUID()}` }), { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const idemKey = `r-open-${randomUUID()}`;
    const openRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: idemKey,
          disposition: "answered_positive",
          notes: "Booked Saturday",
          rsvp_shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(openRes.status).toBe(200);
    const openBody = (await openRes.json()) as { status: string; outbox_id: string | null };
    expect(openBody.status).toBe("recorded");
    expect(openBody.outbox_id).not.toBeNull();
    expect(resendCalls).toHaveLength(1);

    // Idempotent replay -> 200 duplicate (no second Resend call)
    const dupRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: idemKey,
          disposition: "answered_positive",
          notes: "Booked Saturday",
          rsvp_shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { status: string }).status).toBe("duplicate");
    expect(resendCalls).toHaveLength(1);

    // Mismatched payload -> 409 idempotency_conflict
    const conflictRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${c1Json.item.id}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: idemKey,
          disposition: "answered_declined",
          notes: "Different",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: c1Json.item.id }) },
    );
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { code: string }).code).toBe("idempotency_conflict");

    // org1 claims pDnc in sess1 (wait: org2 currently holds pDnc in sess2 -> release first)
    const { data: sess2Dnc } = await admin
      .from("call_queue_items")
      .select("id")
      .eq("session_id", sess2)
      .eq("person_id", pDnc)
      .single();

    const relRes = await releasePost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${sess2Dnc!.id}/release`, {
        method: "POST",
        jar: org2.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: sess2Dnc!.id }) },
    );
    expect(relRes.status).toBe(200);

    // org1 claims pDnc and records do_not_call -> cascades to sess2
    const cDnc = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sess1}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sess1 }) },
    );
    const dncItemId = ((await cDnc.json()) as { item: { id: string } }).item.id;
    const dncRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${dncItemId}/result`, {
        method: "POST",
        jar: org1.jar,
        json: {
          idempotency_key: `r-dnc-${randomUUID()}`,
          disposition: "do_not_call",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: dncItemId }) },
    );
    expect(dncRes.status).toBe(200);

    const { data: cascaded } = await admin
      .from("call_queue_items")
      .select("status")
      .eq("id", sess2Dnc!.id)
      .single();
    expect(cascaded?.status).toBe("dnc_suppressed");

    // Exhausted queue returns { item: null }
    const emptyClaim = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${sess1}/claim`, {
        method: "POST",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: sess1 }) },
    );
    expect(emptyClaim.status).toBe(200);
    expect(((await emptyClaim.json()) as { item: null }).item).toBeNull();
  });

  it("enforces call_time MFA step-up, mid-call can_call_time revocation, and pledge logging", async () => {
    const pDonor = await insertPerson({
      orgId: orgAId,
      firstName: "Dev",
      lastName: "Donor",
    });

    const ctSessId = (
      (
        await admin.rpc("create_call_session", {
          p_org_id: orgAId,
          p_actor_user_id: adminA.id,
          p_actor_aal: "aal2",
          p_session_type: "call_time",
          p_title: "C2.3 Call Time Live",
          p_script_id: ctScriptId,
        })
      ).data as { id: string }
    ).id;

    await admin.rpc("populate_call_session_queue", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_id: ctSessId,
      p_person_ids: [pDonor],
    });

    // can_call_time at aal1 blocked with 403 mfa_required
    const blockedAal1 = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessId}/claim`, {
        method: "POST",
        jar: ctUser.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessId }) },
    );
    expect(blockedAal1.status).toBe(403);
    expect(blockedAal1.headers.get("cache-control")).toBe("no-store");
    expect(((await blockedAal1.json()) as { code: string }).code).toBe("mfa_required");

    // Step up to aal2 -> claim succeeds with external_donate_url
    await enrollAndVerifyTotp(ctUser.jar);
    const claimOk = await claimPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/sessions/${ctSessId}/claim`, {
        method: "POST",
        jar: ctUser.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, sessionId: ctSessId }) },
    );
    expect(claimOk.status).toBe(200);
    const claimBody = (await claimOk.json()) as {
      item: { id: string };
      external_donate_url: string | null;
    };
    expect(claimBody.external_donate_url).toBe("https://secure.example.com/donate/c23");

    // Revoke can_call_time mid-call -> saving result returns 403
    await admin
      .from("memberships")
      .update({ can_call_time: false })
      .eq("org_id", orgAId)
      .eq("user_id", ctUser.id);

    const revokedRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${claimBody.item.id}/result`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          idempotency_key: `ct-rev-${randomUUID()}`,
          disposition: "answered_positive",
          pledge_amount_cents: 25000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: claimBody.item.id }) },
    );
    expect(revokedRes.status).toBe(403);

    // Restore can_call_time -> pledge saves cleanly
    await admin
      .from("memberships")
      .update({ can_call_time: true })
      .eq("org_id", orgAId)
      .eq("user_id", ctUser.id);

    const okRes = await resultPost(
      makeRequest(`/api/orgs/${orgASlug}/calling/queue-items/${claimBody.item.id}/result`, {
        method: "POST",
        jar: ctUser.jar,
        json: {
          idempotency_key: `ct-ok-${randomUUID()}`,
          disposition: "answered_positive",
          pledge_amount_cents: 25000,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, queueItemId: claimBody.item.id }) },
    );
    expect(okRes.status).toBe(200);

    const { data: acts } = await admin
      .from("supporter_activities")
      .select("activity_type, status, amount_cents, visibility")
      .eq("org_id", orgAId)
      .eq("person_id", pDonor);
    expect(acts).toEqual([
      {
        activity_type: "donation_pledge",
        status: "planned",
        amount_cents: 25000,
        visibility: "staff_only",
      },
    ]);
  });

  it("enforces shift debrief RBAC and renders zero-PII upgraded Weekly Coordinator Digest", async () => {
    // Future date rejected with 422
    const futureRes = await debriefsPost(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, {
        method: "POST",
        jar: org1.jar,
        json: {
          debrief_date: "2099-01-01",
          turnout_vibe: "steady",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(futureRes.status).toBe(422);
    expect(futureRes.headers.get("cache-control")).toBe("no-store");

    // Supporter denied
    const supRes = await debriefsGet(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, { jar: supporter.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(supRes.status).toBe(403);

    // Suspended org write denied
    const suspRes = await debriefsPost(
      makeRequest(`/api/orgs/${suspSlug}/debriefs`, {
        method: "POST",
        jar: adminA.jar,
        json: { debrief_date: orgToday, turnout_vibe: "strong" },
      }),
      { params: Promise.resolve({ orgSlug: suspSlug }) },
    );
    expect(suspRes.status).toBe(403);

    // org1 creates debrief with sentinel PII notes
    const createRes = await debriefsPost(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, {
        method: "POST",
        jar: org1.jar,
        json: {
          debrief_date: orgToday,
          turnout_vibe: "strong",
          issue_tags: ["housing", "taxes"],
          issue_notes: "SECRET_ISSUE_NOTE_C23",
          turf_blockers: "SECRET_BLOCKER_C23",
          standout_volunteers: "SECRET_STANDOUT_C23",
          general_notes: "SECRET_GENERAL_C23",
          event_id: targetEventId,
          shift_id: openShiftId,
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(createRes.status).toBe(201);
    const debriefId = ((await createRes.json()) as { debrief: { id: string } }).debrief.id;

    // platform_admin can read, cannot write
    const platGet = await debriefsGet(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, { jar: platAdmin.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(platGet.status).toBe(200);

    const platPost = await debriefsPost(
      makeRequest(`/api/orgs/${orgASlug}/debriefs`, {
        method: "POST",
        jar: platAdmin.jar,
        json: { debrief_date: orgToday, turnout_vibe: "strong" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(platPost.status).toBe(403);

    // org2 cannot edit org1's debrief; org1 can edit own; org1 cannot delete
    const org2Edit = await debriefPatch(
      makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
        method: "PATCH",
        jar: org2.jar,
        json: { debrief_date: orgToday, turnout_vibe: "tough" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
    );
    expect(org2Edit.status).toBe(403);

    const org1Edit = await debriefPatch(
      makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
        method: "PATCH",
        jar: org1.jar,
        json: {
          debrief_date: orgToday,
          turnout_vibe: "steady",
          issue_tags: ["housing", "healthcare"],
          issue_notes: "SECRET_ISSUE_NOTE_C23",
          turf_blockers: "SECRET_BLOCKER_C23",
          standout_volunteers: "SECRET_STANDOUT_C23",
          general_notes: "SECRET_GENERAL_C23",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
    );
    expect(org1Edit.status).toBe(200);

    const org1Del = await debriefDelete(
      makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
        method: "DELETE",
        jar: org1.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
    );
    expect(org1Del.status).toBe(403);

    // Weekly Digest stats + render prove zero PII & zero call_time leakage
    const { data: statsData, error: statsErr } = await admin.rpc(
      "get_weekly_digest_stats",
      { p_org_id: orgAId },
    );
    expect(statsErr).toBeNull();

    const stats = statsData as unknown as DigestStatsPayload;
    // Inject an unknown tag defensively to prove renderer ignores non-allowlisted tags
    stats.last_7d_debriefs?.top_issue_tags.push({
      tag: "<script>alert(1)</script>",
      count: 9,
    });

    const rendered = renderWeeklyDigestEmail({
      orgName: "C2.3 Org A",
      orgSlug: orgASlug,
      timeZone: "America/New_York",
      isoWeek: "2026-W52",
      dashboardUrl: `http://localhost:3000/app/${orgASlug}`,
      unsubscribeUrl: "http://localhost:3000/unsubscribe/digest/fake",
      stats,
      winPlanSummary: null,
    });

    expect(rendered.html).toContain("Last 7 Days Volunteer Recruitment Calls");
    expect(rendered.html).toContain("Last 7 Days Shift Debriefs");
    expect(rendered.html).toContain("Healthcare");
    expect(rendered.html).toContain("Housing");
    expect(rendered.text).toContain("Shifts Booked: 1");

    for (const secret of [
      "SECRET_ISSUE_NOTE_C23",
      "SECRET_BLOCKER_C23",
      "SECRET_STANDOUT_C23",
      "SECRET_GENERAL_C23",
      "25000",
      "<script>",
      "alert(1)",
    ]) {
      expect(rendered.html).not.toContain(secret);
      expect(rendered.text).not.toContain(secret);
    }

    // Admin (aal2) can delete debrief
    const admDel = await debriefDelete(
      makeRequest(`/api/orgs/${orgASlug}/debriefs/${debriefId}`, {
        method: "DELETE",
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, debriefId }) },
    );
    expect(admDel.status).toBe(200);
  });
});
