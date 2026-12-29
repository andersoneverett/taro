import { createHash, createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as broadcastCancelPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/cancel/route";
import { GET as broadcastEstimateGet } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/estimate/route";
import {
  DELETE as broadcastDelete,
  GET as broadcastGet,
  PATCH as broadcastPatch,
} from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/route";
import { POST as broadcastSendPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/send/route";
import { POST as broadcastTestSendPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/test-send/route";
import {
  GET as broadcastsGet,
  POST as broadcastsPost,
} from "@/app/api/orgs/[orgSlug]/broadcasts/route";
import { POST as resendWebhookPost } from "@/app/api/webhooks/resend/route";
import { POST as unsubscribePost } from "@/app/unsubscribe/[token]/route";
import { processBroadcastSends } from "@/lib/email/broadcast";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken, deriveVersionedToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  APP_ORIGIN,
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function unsubToken(personId: string) {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  });
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function signResendWebhook(rawBody: string, secret: string): Record<string, string> {
  const base64Part = secret.startsWith("whsec_")
    ? secret.slice("whsec_".length)
    : secret;
  const key = Buffer.from(base64Part, "base64");
  const svixId = `msg_${randomUUID().replace(/-/g, "")}`;
  const svixTimestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "content-type": "application/json",
    "svix-id": svixId,
    "svix-timestamp": svixTimestamp,
    "svix-signature": `v1,${sig}`,
  };
}

describe("Batch C3a Stage C3a-3: Broadcast APIs, Cron Phase 4, Unsubscribe Scope & Webhook", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSuppressedEmails: string[] = [];
  const realFetch = globalThis.fetch;
  const prevFromAddress = process.env.EMAIL_FROM_ADDRESS;

  let orgAId = "";
  let orgASlug = "";
  let orgBId = "";
  let orgBSlug = "";
  let suspId = "";
  let suspSlug = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let adminAAal1!: { id: string; email: string; jar: CookieJar };
  let organizerA!: { id: string; email: string; jar: CookieJar };
  let callTimeA!: { id: string; email: string; jar: CookieJar };
  let platAdmin!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };
  let adminB!: { id: string; email: string; jar: CookieJar };

  let volSegmentId = "";
  let finSegmentId = "";
  let flipSegmentId = "";
  let eventId = "";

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
    broadcastOptOut?: boolean;
    remindersOptOut?: boolean;
    doNotContact?: boolean;
    badEmail?: boolean;
  }) {
    const id = randomUUID();
    const bcastOut = params.broadcastOptOut ?? false;
    const dnc = params.doNotContact ?? false;
    const email = (
      params.email ??
      `${params.firstName.toLowerCase().replace(/[^a-z0-9]/g, "")}-${randomUUID().slice(0, 8)}@example.com`
    ).toLowerCase();
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email,
      notes: "",
      do_not_contact: dnc,
      do_not_contact_at: dnc ? new Date().toISOString() : null,
      bad_email: params.badEmail ?? false,
      reminders_opt_out: params.remindersOptOut ?? false,
      broadcast_opt_out: bcastOut,
      broadcast_opt_out_at: bcastOut ? new Date().toISOString() : null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubToken(id).tokenHash,
    });
    if (error) throw error;
    return { id, email };
  }

  function mockResendFetch(
    handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
  ) {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.resend.com")) {
        return Promise.resolve(handler(url, init));
      }
      return realFetch(input as RequestInfo | URL, init);
    });
  }

  beforeAll(async () => {
    process.env.EMAIL_FROM_ADDRESS = "Taro Updates <updates@tarocampaign.org>";
    orgASlug = `c3a3-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c3a3-b-${randomUUID().slice(0, 8)}`;
    suspSlug = `c3a3-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C3a3 Org A", slug: orgASlug, timezone: "America/New_York", brand_color: "#2E6F5E", status: "active" },
        { name: "C3a3 Org B", slug: orgBSlug, timezone: "America/New_York", brand_color: "#5B3E8C", status: "active" },
        {
          name: "C3a3 Suspended",
          slug: suspSlug,
          timezone: "America/New_York",
          brand_color: "#5B3E8C",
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

    await admin.from("org_private_settings").insert({
      org_id: orgAId,
      contact_email: "ops@c3a3.org",
      paid_for_by: "Paid for by C3a3 Org A",
      mailing_address: "100 Democracy Way, Boston MA",
    });

    const [aU, a1U, oU, ctU, pU, sU, bU] = await Promise.all([
      createUser("c3a3-adm"),
      createUser("c3a3-adm1"),
      createUser("c3a3-org"),
      createUser("c3a3-ct"),
      createUser("c3a3-plat"),
      createUser("c3a3-sup"),
      createUser("c3a3-admb"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: a1U.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
      { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgBId, user_id: bU.id, role: "admin", can_call_time: false },
    ]);
    await admin.from("platform_admins").insert({ user_id: pU.id });

    const suppP = await insertPerson({
      orgId: orgAId,
      firstName: "Supp",
      lastName: "One",
      email: sU.email,
    });
    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: suppP.id,
      user_id: sU.id,
    });

    // Seed segments (non-financial, financial, and flip segment)
    const { data: volSeg } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: aU.id,
      p_actor_aal: "aal2",
      p_name: `VolSeg ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "volunteer" },
    });
    const { data: finSeg } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: aU.id,
      p_actor_aal: "aal2",
      p_name: `FinSeg ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    const { data: flipSeg } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: aU.id,
      p_actor_aal: "aal2",
      p_name: `FlipSeg ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "yard_sign" },
    });
    volSegmentId = volSeg!.id;
    finSegmentId = finSeg!.id;
    flipSegmentId = flipSeg!.id;

    // Published event + shift
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C3a3 Canvass",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        address_public: true,
        visibility: "public",
        status: "published",
      })
      .select("id")
      .single();
    eventId = ev!.id;

    const { data: sh } = await admin
      .from("shifts")
      .insert({
        org_id: orgAId,
        event_id: eventId,
        starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
        ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
        status: "active",
      })
      .select("id")
      .single();

    // Seed event attendees (2 eligible, 1 broadcast opted-out, 1 DNC)
    const p1 = await insertPerson({ orgId: orgAId, firstName: "Vol", lastName: "One" });
    const p2 = await insertPerson({ orgId: orgAId, firstName: "Vol", lastName: "Two" });
    const pOpt = await insertPerson({ orgId: orgAId, firstName: "Opt", lastName: "Out", broadcastOptOut: true });
    const pDnc = await insertPerson({ orgId: orgAId, firstName: "Dnc", lastName: "User", doNotContact: true });
    await admin.from("rsvps").insert([
      { org_id: orgAId, event_id: eventId, shift_id: sh!.id, person_id: p1.id, status: "confirmed" },
      { org_id: orgAId, event_id: eventId, shift_id: sh!.id, person_id: p2.id, status: "attended" },
      { org_id: orgAId, event_id: eventId, shift_id: sh!.id, person_id: pOpt.id, status: "confirmed" },
      { org_id: orgAId, event_id: eventId, shift_id: sh!.id, person_id: pDnc.id, status: "confirmed" },
    ]);

    const [aJar, a1Jar, oJar, ctJar, pJar, sJar, bJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(a1U.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(pU.email),
      signInUserViaMagicLink(sU.email),
      signInUserViaMagicLink(bU.email),
    ]);

    await Promise.all([
      enrollAndVerifyTotp(aJar),
      enrollAndVerifyTotp(ctJar),
      enrollAndVerifyTotp(pJar),
      enrollAndVerifyTotp(bJar),
    ]);

    adminA = { ...aU, jar: aJar };
    adminAAal1 = { ...a1U, jar: a1Jar };
    organizerA = { ...oU, jar: oJar };
    callTimeA = { ...ctU, jar: ctJar };
    platAdmin = { ...pU, jar: pJar };
    supporterUser = { ...sU, jar: sJar };
    adminB = { ...bU, jar: bJar };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (prevFromAddress === undefined) {
      delete process.env.EMAIL_FROM_ADDRESS;
    } else {
      process.env.EMAIL_FROM_ADDRESS = prevFromAddress;
    }
    if (createdSuppressedEmails.length > 0) {
      await admin
        .from("email_suppressions")
        .delete()
        .in("email", createdSuppressedEmails);
    }
    if (createdOrgIds.length > 0) {
      await admin.from("orgs").delete().in("id", createdOrgIds);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  it("enforces RBAC, MFA, financial live-flip, Platform Admin read-only, suspended-org, and cross-org guards", async () => {
    const orgCtx = { params: Promise.resolve({ orgSlug: orgASlug }) };
    const suspCtx = { params: Promise.resolve({ orgSlug: suspSlug }) };

    const createPayload = {
      title: "Vol Blast",
      subject: "Hello Volunteers",
      body_markdown: "Join us!",
      audience_type: "segment",
      segment_id: volSegmentId,
    };
    const finPayload = {
      title: "Donor Blast",
      subject: "Hello Donors",
      body_markdown: "Thank you!",
      audience_type: "segment",
      segment_id: finSegmentId,
    };

    // Unauth -> 401
    expect((await broadcastsGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts`), orgCtx)).status).toBe(401);

    // Supporter & cross-org admin -> 403
    for (const jar of [supporterUser.jar, adminB.jar]) {
      expect((await broadcastsGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { jar }), orgCtx)).status).toBe(403);
      expect((await broadcastsPost(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { method: "POST", jar, json: createPayload }), orgCtx)).status).toBe(403);
    }

    // Admin at aal1 -> 403 mfa_required
    const aal1Res = await broadcastsGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { jar: adminAAal1.jar }), orgCtx);
    expect(aal1Res.status).toBe(403);
    expect(((await aal1Res.json()) as { code: string }).code).toBe("mfa_required");

    // Non-financial organizer can create non-financial draft, CANNOT create financial draft
    const volCreate = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { method: "POST", jar: organizerA.jar, json: createPayload }),
      orgCtx,
    );
    expect(volCreate.status).toBe(201);
    const volBcId = (await volCreate.json()).broadcast.id as string;

    const finCreateDenied = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { method: "POST", jar: organizerA.jar, json: finPayload }),
      orgCtx,
    );
    expect(finCreateDenied.status).toBe(403);

    // Call-time organizer (aal2) CAN create financial draft
    const finCreateOk = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { method: "POST", jar: callTimeA.jar, json: finPayload }),
      orgCtx,
    );
    expect(finCreateOk.status).toBe(201);
    const finBcId = (await finCreateOk.json()).broadcast.id as string;

    // Draft created on flipSegment starts non-financial, then flipSegment becomes financial!
    const flipCreate = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, {
        method: "POST",
        jar: organizerA.jar,
        json: { ...createPayload, title: "Flip Blast", segment_id: flipSegmentId },
      }),
      orgCtx,
    );
    expect(flipCreate.status).toBe(201);
    const flipBcId = (await flipCreate.json()).broadcast.id as string;

    await admin
      .from("saved_segments")
      .update({
        filter_spec: { activity_type: "donation_pledge" },
        requires_financial_access: true,
      })
      .eq("id", flipSegmentId);

    // List hides BOTH finBcId AND flipBcId from non-financial organizer
    const orgList = await broadcastsGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { jar: organizerA.jar }), orgCtx);
    expect(orgList.status).toBe(200);
    const orgIds = new Set(((await orgList.json()).broadcasts as Array<{ id: string }>).map((b) => b.id));
    expect(orgIds.has(volBcId)).toBe(true);
    expect(orgIds.has(finBcId)).toBe(false);
    expect(orgIds.has(flipBcId)).toBe(false);

    // Detail, estimate, test-send, patch, delete ALL deny non-financial organizer on flipBcId
    const flipCtx = { params: Promise.resolve({ orgSlug: orgASlug, broadcastId: flipBcId }) };
    expect((await broadcastGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${flipBcId}`, { jar: organizerA.jar }), flipCtx)).status).toBe(403);
    expect((await broadcastEstimateGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${flipBcId}/estimate`, { jar: organizerA.jar }), flipCtx)).status).toBe(403);
    expect((await broadcastTestSendPost(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${flipBcId}/test-send`, { method: "POST", jar: organizerA.jar }), flipCtx)).status).toBe(403);
    expect((await broadcastDelete(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${flipBcId}`, { method: "DELETE", jar: organizerA.jar }), flipCtx)).status).toBe(403);

    // Platform Admin (read-only): GET 200, POST/PATCH/DELETE/send/cancel 403
    expect((await broadcastsGet(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { jar: platAdmin.jar }), orgCtx)).status).toBe(200);
    expect((await broadcastsPost(makeRequest(`/api/orgs/${orgASlug}/broadcasts`, { method: "POST", jar: platAdmin.jar, json: createPayload }), orgCtx)).status).toBe(403);

    // Suspended org: GET 200, POST 403 org_suspended
    expect((await broadcastsGet(makeRequest(`/api/orgs/${suspSlug}/broadcasts`, { jar: adminA.jar }), suspCtx)).status).toBe(200);
    const suspPost = await broadcastsPost(
      makeRequest(`/api/orgs/${suspSlug}/broadcasts`, { method: "POST", jar: adminA.jar, json: createPayload }),
      suspCtx,
    );
    expect(suspPost.status).toBe(403);
    expect(((await suspPost.json()) as { code: string }).code).toBe("org_suspended");

    // Organizer & call-time organizer DENIED send & cancel
    const volCtx = { params: Promise.resolve({ orgSlug: orgASlug, broadcastId: volBcId }) };
    for (const jar of [organizerA.jar, callTimeA.jar]) {
      expect((await broadcastSendPost(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${volBcId}/send`, { method: "POST", jar, json: { expected_updated_at: new Date().toISOString() } }), volCtx)).status).toBe(403);
      expect((await broadcastCancelPost(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${volBcId}/cancel`, { method: "POST", jar }), volCtx)).status).toBe(403);
    }

    // Delete works for draft
    expect((await broadcastDelete(makeRequest(`/api/orgs/${orgASlug}/broadcasts/${volBcId}`, { method: "DELETE", jar: organizerA.jar }), volCtx)).status).toBe(200);
  });

  it("supports estimate, self-only test-send (5/hr rate limit), stale guards on send, and cancel", async () => {
    const sentToAddresses: string[] = [];
    mockResendFetch((_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { to: string };
      sentToAddresses.push(parsed.to);
      return new Response(JSON.stringify({ id: `re_test_${randomUUID()}` }), { status: 200 });
    });

    const orgCtx = { params: Promise.resolve({ orgSlug: orgASlug }) };
    const createRes = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          title: "Event Reminder Blast",
          subject: "Saturday Canvass",
          body_markdown: "See you **Saturday**!",
          audience_type: "event_attendees",
          event_id: eventId,
          event_rsvp_scope: "all_active",
        },
      }),
      orgCtx,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).broadcast as { id: string; updated_at: string };
    const bcCtx = { params: Promise.resolve({ orgSlug: orgASlug, broadcastId: created.id }) };

    // Estimate excludes broadcast_opt_out & do_not_contact (2 of 4 eligible)
    const estRes = await broadcastEstimateGet(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/estimate`, { jar: organizerA.jar }),
      bcCtx,
    );
    expect(estRes.status).toBe(200);
    const est = (await estRes.json()) as { eligible_count: number; estimated_drain_minutes: number; exceeds_cap: boolean };
    expect(est.eligible_count).toBe(2);
    expect(est.estimated_drain_minutes).toBe(15);
    expect(est.exceeds_cap).toBe(false);

    // Self-only test-send: 5 allowed, 6th returns 429 rate_limited
    for (let i = 0; i < 5; i += 1) {
      const tRes = await broadcastTestSendPost(
        makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/test-send`, { method: "POST", jar: organizerA.jar }),
        bcCtx,
      );
      expect(tRes.status).toBe(200);
    }
    expect(sentToAddresses).toEqual(Array(5).fill(organizerA.email));
    const sixth = await broadcastTestSendPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/test-send`, { method: "POST", jar: organizerA.jar }),
      bcCtx,
    );
    expect(sixth.status).toBe(429);
    expect(((await sixth.json()) as { code: string }).code).toBe("rate_limited");

    // Stale draft guard -> 409 draft_modified
    const staleSend = await broadcastSendPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/send`, {
        method: "POST",
        jar: adminA.jar,
        json: { expected_updated_at: "2020-01-01T00:00:00.000Z" },
      }),
      bcCtx,
    );
    expect(staleSend.status).toBe(409);
    expect(((await staleSend.json()) as { code: string }).code).toBe("draft_modified");

    // Valid send by admin (aal2)
    const sendRes = await broadcastSendPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/send`, {
        method: "POST",
        jar: adminA.jar,
        json: { expected_updated_at: created.updated_at },
      }),
      bcCtx,
    );
    expect(sendRes.status).toBe(200);
    expect((await sendRes.json()).broadcast.recipient_snapshot_count).toBe(2);

    // Segment hash stale check + live hash match
    const segCreate = await broadcastsPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          title: "Seg Blast",
          subject: "Seg Subject",
          body_markdown: "Hello",
          audience_type: "segment",
          segment_id: volSegmentId,
        },
      }),
      orgCtx,
    );
    const segBc = (await segCreate.json()).broadcast as { id: string; updated_at: string };
    const segCtx = { params: Promise.resolve({ orgSlug: orgASlug, broadcastId: segBc.id }) };
    const badHashRes = await broadcastSendPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${segBc.id}/send`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          expected_updated_at: segBc.updated_at,
          expected_segment_hash: "0".repeat(64),
        },
      }),
      segCtx,
    );
    expect(badHashRes.status).toBe(409);
    expect(((await badHashRes.json()) as { code: string }).code).toBe("segment_modified");

    // PATCH + Cancel test
    const patchRes = await broadcastPatch(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${segBc.id}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: {
          title: "Seg Blast Updated",
          subject: "Seg Subject 2",
          body_markdown: "Updated body",
          audience_type: "segment",
          segment_id: volSegmentId,
        },
      }),
      segCtx,
    );
    expect(patchRes.status).toBe(200);

    const cancelRes = await broadcastCancelPost(
      makeRequest(`/api/orgs/${orgASlug}/broadcasts/${created.id}/cancel`, { method: "POST", jar: adminA.jar }),
      bcCtx,
    );
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).broadcast.status).toBe("cancelled");
  });

  it("handles /unsubscribe?scope=broadcast preserving reminders_opt_out and original timestamp, plus merged alias fallback", async () => {
    const primary = await insertPerson({ orgId: orgAId, firstName: "Pri", lastName: "Unsub" });
    const secondary = await insertPerson({ orgId: orgAId, firstName: "Sec", lastName: "Unsub" });

    // Merge secondary into primary -> creates person_unsubscribe_aliases row
    const { error: mergeErr } = await admin.rpc("merge_supporter_people", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: primary.id,
      p_secondary_person_id: secondary.id,
    });
    expect(mergeErr).toBeNull();

    const rawSecToken = deriveRawToken({
      purpose: "unsubscribe",
      keyVersion: 1,
      rowId: secondary.id,
      secrets: TEST_TOKEN_SECRETS,
    });

    const firstRes = await unsubscribePost(
      new NextRequest(new URL(`/unsubscribe/${rawSecToken}?scope=broadcast`, APP_ORIGIN), {
        method: "POST",
        headers: { accept: "application/json" },
      }),
      { params: Promise.resolve({ token: rawSecToken }) },
    );
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toEqual({ ok: true, broadcast_opt_out: true });

    const { data: afterFirst } = await admin
      .from("people")
      .select("reminders_opt_out, broadcast_opt_out, broadcast_opt_out_at")
      .eq("id", primary.id)
      .single();
    expect(afterFirst!.reminders_opt_out).toBe(false);
    expect(afterFirst!.broadcast_opt_out).toBe(true);
    expect(afterFirst!.broadcast_opt_out_at).not.toBeNull();

    const originalTs = afterFirst!.broadcast_opt_out_at;
    await new Promise((r) => setTimeout(r, 25));

    // Repeat POST must preserve the original broadcast_opt_out_at timestamp
    const secondRes = await unsubscribePost(
      new NextRequest(new URL(`/unsubscribe/${rawSecToken}?scope=broadcast`, APP_ORIGIN), {
        method: "POST",
        headers: { accept: "application/json" },
      }),
      { params: Promise.resolve({ token: rawSecToken }) },
    );
    expect(secondRes.status).toBe(200);

    const { data: afterSecond } = await admin
      .from("people")
      .select("broadcast_opt_out_at")
      .eq("id", primary.id)
      .single();
    expect(afterSecond!.broadcast_opt_out_at).toBe(originalTs);
  });

  it("drains broadcasts in Cron Phase 4 (429 retry, suppression, cancel race, 23h cutoff) and attributes Resend webhooks idempotently", async () => {
    const pSent = await insertPerson({ orgId: orgAId, firstName: "Send", lastName: "Ok" });
    const pSup = await insertPerson({ orgId: orgAId, firstName: "Sup", lastName: "Live" });
    const p429 = await insertPerson({ orgId: orgAId, firstName: "Rate", lastName: "Limit" });
    const pExpired = await insertPerson({ orgId: orgAId, firstName: "Old", lastName: "Frozen" });

    const { data: bc } = await admin.rpc("create_broadcast_email", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_title: "Cron Drain Test",
      p_subject: "Drain Subject",
      p_body_markdown: "Hello **world**",
      p_audience_type: "event_attendees",
      p_event_id: eventId,
      p_event_rsvp_scope: "all_active",
    });

    await admin
      .from("broadcast_emails")
      .update({ status: "queued", queued_at: new Date().toISOString() })
      .eq("id", bc!.id);

    const { data: insertedSends, error: insErr } = await admin
      .from("broadcast_sends")
      .insert([
        {
          org_id: orgAId,
          broadcast_id: bc!.id,
          person_id: pSent.id,
          recipient_email_hash: sha256Hex(`${orgAId}:${bc!.id}:${pSent.email}`),
          status: "pending",
          attempt_count: 0,
          claim_expires_at: null,
          payload_frozen_at: null,
        },
        {
          org_id: orgAId,
          broadcast_id: bc!.id,
          person_id: pSup.id,
          recipient_email_hash: sha256Hex(`${orgAId}:${bc!.id}:${pSup.email}`),
          status: "pending",
          attempt_count: 0,
          claim_expires_at: null,
          payload_frozen_at: null,
        },
        {
          org_id: orgAId,
          broadcast_id: bc!.id,
          person_id: p429.id,
          recipient_email_hash: sha256Hex(`${orgAId}:${bc!.id}:${p429.email}`),
          status: "pending",
          attempt_count: 0,
          claim_expires_at: null,
          payload_frozen_at: null,
        },
        {
          org_id: orgAId,
          broadcast_id: bc!.id,
          person_id: pExpired.id,
          recipient_email_hash: sha256Hex(`${orgAId}:${bc!.id}:${pExpired.email}`),
          status: "processing",
          attempt_count: 1,
          claim_expires_at: new Date(Date.now() - 60_000).toISOString(),
          payload_frozen_at: new Date(Date.now() - 24 * 3600_000).toISOString(),
        },
      ])
      .select("id, person_id");
    if (insErr || !insertedSends) throw insErr;

    const sendSentId = insertedSends!.find((s) => s.person_id === pSent.id)!.id;
    const send429Id = insertedSends!.find((s) => s.person_id === p429.id)!.id;
    const sendExpId = insertedSends!.find((s) => s.person_id === pExpired.id)!.id;

    // Suppress pSup right before drain
    createdSuppressedEmails.push(pSup.email);
    await admin.from("email_suppressions").insert({
      email: pSup.email,
      reason: "complaint",
    });

    const resendCalls: Array<{ idempKey: string | null; to: string; tags: unknown; headers: unknown }> = [];
    const msgId = `re_bcast_${randomUUID()}`;
    mockResendFetch((_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        to: string;
        tags?: unknown;
        headers?: unknown;
      };
      const idempKey = new Headers(init?.headers).get("idempotency-key");
      resendCalls.push({ idempKey, to: parsed.to, tags: parsed.tags, headers: parsed.headers });

      if (parsed.to === p429.email) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "2" } });
      }
      return new Response(JSON.stringify({ id: msgId }), { status: 200 });
    });

    const summary = await processBroadcastSends({
      throttleMs: 0,
      phaseBudgetMs: 10_000,
    });
    expect(summary.sent).toBe(1);
    expect(summary.suppressed).toBe(1);
    expect(summary.deferred).toBe(1);

    const sentCall = resendCalls.find((c) => c.to === pSent.email)!;
    expect(sentCall.idempKey).toBe(`broadcast-send:${sendSentId}`);
    expect(sentCall.tags).toEqual([{ name: "broadcast_send_id", value: sendSentId }]);
    expect((sentCall.headers as Record<string, string>)["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );

    // 429 restored attempt_count to 0 and set status='pending'
    const { data: row429 } = await admin
      .from("broadcast_sends")
      .select("status, attempt_count, last_error")
      .eq("id", send429Id)
      .single();
    expect(row429!.status).toBe("pending");
    expect(row429!.attempt_count).toBe(0);
    expect(row429!.last_error).toBe("rate_limited");

    // 24h frozen row marked unknown by claim_broadcast_sends_batch
    const { data: rowExp } = await admin
      .from("broadcast_sends")
      .select("status, last_error")
      .eq("id", sendExpId)
      .single();
    expect(rowExp!.status).toBe("unknown");
    expect(rowExp!.last_error).toBe("idempotency_window_expired");

    // Signed Resend webhook: duplicate hard bounce increments bounced_count ONCE
    const webhookSecret = getServerEnv().RESEND_WEBHOOK_SECRET;
    createdSuppressedEmails.push(pSent.email);
    const bounceBody = JSON.stringify({
      type: "email.bounced",
      data: {
        email_id: msgId,
        to: [pSent.email],
        bounce: { type: "Permanent" },
      },
    });
    for (let i = 0; i < 2; i += 1) {
      const wRes = await resendWebhookPost(
        new NextRequest(new URL("/api/webhooks/resend", APP_ORIGIN), {
          method: "POST",
          headers: signResendWebhook(bounceBody, webhookSecret),
          body: bounceBody,
        }),
      );
      expect(wRes.status).toBe(200);
    }

    // Fallback tags.broadcast_send_id complaint webhook (no provider_message_id match)
    const complaintBody = JSON.stringify({
      type: "email.complained",
      data: {
        email_id: "re_unmatched_early_webhook",
        to: [pSent.email],
        tags: { broadcast_send_id: sendSentId },
      },
    });
    const cRes = await resendWebhookPost(
      new NextRequest(new URL("/api/webhooks/resend", APP_ORIGIN), {
        method: "POST",
        headers: signResendWebhook(complaintBody, webhookSecret),
        body: complaintBody,
      }),
    );
    expect(cRes.status).toBe(200);

    const { data: bcAfter } = await admin
      .from("broadcast_emails")
      .select("sent_count, suppressed_count, unknown_count, bounced_count, complained_count")
      .eq("id", bc!.id)
      .single();
    expect(bcAfter).toEqual({
      sent_count: 1,
      suppressed_count: 1,
      unknown_count: 1,
      bounced_count: 1,
      complained_count: 1,
    });

    const { data: personAfterWebhook } = await admin
      .from("people")
      .select("bad_email, broadcast_opt_out")
      .eq("id", pSent.id)
      .single();
    expect(personAfterWebhook).toEqual({ bad_email: true, broadcast_opt_out: true });

    // Cancel race: complete_broadcast_email_if_done never overwrites 'cancelled'
    await admin.from("broadcast_emails").update({ status: "cancelled" }).eq("id", bc!.id);
    const { data: doneRes } = await admin.rpc("complete_broadcast_email_if_done", {
      p_broadcast_id: bc!.id,
    });
    expect((doneRes as { status: string }).status).toBe("cancelled");
  });
});
