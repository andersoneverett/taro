import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as hostCheckInPost } from "@/app/api/host/[token]/check-in/route";
import { GET as hostRosterGet } from "@/app/api/host/[token]/route";
import { POST as hostWalkInPost } from "@/app/api/host/[token]/walk-in/route";
import {
  DELETE as manageDelete,
  GET as manageGet,
} from "@/app/api/manage/[token]/route";
import { POST as seriesCancelPost } from "@/app/api/orgs/[orgSlug]/event-series/[seriesId]/cancel/route";
import { POST as seriesCreatePost } from "@/app/api/orgs/[orgSlug]/event-series/route";
import { DELETE as hostDelete } from "@/app/api/orgs/[orgSlug]/events/[eventId]/hosts/[hostId]/route";
import {
  GET as hostsGet,
  POST as hostsPost,
} from "@/app/api/orgs/[orgSlug]/events/[eventId]/hosts/route";
import { GET as rosterCsvGet } from "@/app/api/orgs/[orgSlug]/events/[eventId]/roster.csv/route";
import { GET as peopleCsvGet } from "@/app/api/orgs/[orgSlug]/exports/people.csv/route";
import { POST as meReferralPost } from "@/app/api/orgs/[orgSlug]/me/referral-code/route";
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { POST as bulkPost } from "@/app/api/orgs/[orgSlug]/people/bulk/route";
import { GET as followUpsGet } from "@/app/api/orgs/[orgSlug]/people/follow-ups/route";
import { POST as importPost } from "@/app/api/orgs/[orgSlug]/people/import/route";
import { POST as touchPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/touch/route";
import { GET as peopleListGet } from "@/app/api/orgs/[orgSlug]/people/route";
import { POST as seedStartersPost } from "@/app/api/orgs/[orgSlug]/segments/seed-starters/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { POST as joinPost } from "@/app/api/public/[orgSlug]/join/route";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  makePersonInsert,
  TEST_TOKEN_SECRETS,
  uniqueSlug,
} from "../../db/helpers";
import {
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

function testIp(tag: number): string {
  // Unique synthetic IPv4 per call so repeated runs never share the 127.0.0.1 rate-limit bucket.
  const b = Math.floor(Math.random() * 200) + 1;
  const c = Math.floor(Math.random() * 200) + 1;
  return `10.${tag}.${b}.${c}`;
}

function futureLocalDate(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

function mockResendAndTurnstile(sentEmails: Array<Record<string, unknown>>) {
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("challenges.cloudflare.com")) {
        return new Response(
          JSON.stringify({
            success: true,
            hostname: "localhost",
            action: init?.body ? String(init.body).includes("join") ? "join" : undefined : undefined,
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.resend.com")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        sentEmails.push(body);
        return new Response(
          JSON.stringify({ id: `msg_${randomUUID().slice(0, 8)}` }),
          { status: 200 },
        );
      }
      return originalFetch(input, init);
    },
  );
}

describe("Batch C3b Stage C3b-5: End-to-End Acceptance Suite", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const prevFromAddress = process.env.EMAIL_FROM_ADDRESS;

  let orgId = "";
  let orgSlug = "";
  let adminJar!: CookieJar;
  let organizerJar!: CookieJar;
  let platformAdminJar!: CookieJar;
  let supporterJar!: CookieJar;
  let supporterPersonId = "";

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
    process.env.EMAIL_FROM_ADDRESS =
      "Taro C3b Acceptance <updates@tarocampaign.org>";
    orgSlug = uniqueSlug("c3b5");

    const { data: org, error: orgErr } = await admin
      .from("orgs")
      .insert({
        name: "C3b5 Acceptance Org",
        slug: orgSlug,
        timezone: "America/New_York",
        brand_color: "#5B3E8C",
        status: "active",
      })
      .select("id")
      .single();
    if (orgErr || !org) throw orgErr ?? new Error("org insert failed");
    orgId = org.id;
    createdOrgIds.push(orgId);

    const [adm, orgz, plat, sup] = await Promise.all([
      createUser("c3b5-adm"),
      createUser("c3b5-org"),
      createUser("c3b5-plat"),
      createUser("c3b5-sup"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgId, user_id: adm.id, role: "admin" },
      { org_id: orgId, user_id: orgz.id, role: "organizer" },
    ]);
    await admin.from("platform_admins").insert({ user_id: plat.id });

    const supPerson = makePersonInsert(orgId, sup.email);
    supporterPersonId = supPerson.id;
    await admin.from("people").insert({
      ...supPerson,
      first_name: "Sam",
      last_name: "Supporter",
    });
    await admin.from("person_accounts").insert({
      org_id: orgId,
      user_id: sup.id,
      person_id: supPerson.id,
    });

    [adminJar, organizerJar, platformAdminJar, supporterJar] =
      await Promise.all([
        signInUserViaMagicLink(adm.email),
        signInUserViaMagicLink(orgz.email),
        signInUserViaMagicLink(plat.email),
        signInUserViaMagicLink(sup.email),
      ]);
    await Promise.all([
      enrollAndVerifyTotp(adminJar),
      enrollAndVerifyTotp(platformAdminJar),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    process.env.EMAIL_FROM_ADDRESS = prevFromAddress;
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("Journey 1: recurring series creation, FIFO waitlist auto-promotion via DELETE /api/manage/[token], direct-RSVP block, and series cancel closure", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockResendAndTurnstile(sentEmails);

    const clientRequestId = `c3b5-series-${randomUUID()}`;
    const seriesPayload = {
      client_request_id: clientRequestId,
      title: "Weekly Canvass C3b5",
      event_type: "canvass",
      location_type: "in_person",
      address_text: "400 Elm St, Boston, MA",
      recurrence_rule: "weekly",
      occurrence_count: 3,
      anchor_local_date: futureLocalDate(12),
      local_start_time: "10:00",
      duration_minutes: 120,
      timezone: "America/New_York",
      shift_template: [
        {
          offset_minutes: 0,
          duration_minutes: 120,
          capacity: 1,
          waitlist_enabled: true,
        },
      ],
    };

    const createRes = await seriesCreatePost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series`, {
        method: "POST",
        jar: adminJar,
        json: seriesPayload,
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      series_id: string;
      replayed: boolean;
      event_ids: string[];
    };
    expect(created.replayed).toBe(false);
    expect(created.event_ids).toHaveLength(3);

    // Replay returns 200 with same series_id.
    const replayRes = await seriesCreatePost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series`, {
        method: "POST",
        jar: adminJar,
        json: seriesPayload,
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as {
      series_id: string;
      replayed: boolean;
    };
    expect(replayed.replayed).toBe(true);
    expect(replayed.series_id).toBe(created.series_id);

    // Fetch occurrence #1 shift.
    const event1Id = created.event_ids[0]!;
    const shift1 = (
      await admin
        .from("shifts")
        .select("id")
        .eq("org_id", orgId)
        .eq("event_id", event1Id)
        .single()
    ).data!;

    // Fill shift capacity (1/1).
    const activeEmail = `active-${randomUUID().slice(0, 8)}@example.com`;
    const rsvp1Res = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgSlug}/events/${event1Id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": testIp(1) },
          body: JSON.stringify({
            first_name: "First",
            last_name: "Confirmed",
            email: activeEmail,
            shift_ids: [shift1.id],
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event1Id }) },
    );
    expect(rsvp1Res.status).toBe(201);

    // Enqueue 2 volunteers onto the waitlist (FIFO #1, FIFO #2).
    const w1Email = `wait1-${randomUUID().slice(0, 8)}@example.com`;
    const w2Email = `wait2-${randomUUID().slice(0, 8)}@example.com`;
    const w1Res = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgSlug}/events/${event1Id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": testIp(2) },
          body: JSON.stringify({
            first_name: "Wait",
            last_name: "One",
            email: w1Email,
            shift_ids: [shift1.id],
            join_waitlist: true,
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event1Id }) },
    );
    expect(w1Res.status).toBe(201);

    const w2Res = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgSlug}/events/${event1Id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": testIp(3) },
          body: JSON.stringify({
            first_name: "Wait",
            last_name: "Two",
            email: w2Email,
            shift_ids: [shift1.id],
            join_waitlist: true,
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event1Id }) },
    );
    expect(w2Res.status).toBe(201);

    // Direct RSVP without join_waitlist when full returns 409 shift_full.
    const fullRes = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgSlug}/events/${event1Id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": testIp(4) },
          body: JSON.stringify({
            first_name: "Line",
            last_name: "Jumper",
            email: `jump-${randomUUID().slice(0, 8)}@example.com`,
            shift_ids: [shift1.id],
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event1Id }) },
    );
    expect(fullRes.status).toBe(409);
    const fullJson = (await fullRes.json()) as { code?: string };
    expect(fullJson.code).toBe("shift_full");

    // Anti-line-jumping: direct RSVP on an open shift that has an eligible waiting entry returns 409 shift_waitlist_active.
    const event2Id = created.event_ids[1]!;
    const shift2 = (
      await admin
        .from("shifts")
        .select("id")
        .eq("org_id", orgId)
        .eq("event_id", event2Id)
        .single()
    ).data!;
    const wait2PersonForLineJump = makePersonInsert(
      orgId,
      `lj-wait-${randomUUID().slice(0, 8)}@example.com`,
    );
    const ljInsErr = (await admin.from("people").insert(wait2PersonForLineJump)).error;
    expect(ljInsErr).toBeNull();
    const ljWaitErr = (
      await admin.from("shift_waitlist_entries").insert({
        org_id: orgId,
        event_id: event2Id,
        shift_id: shift2.id,
        person_id: wait2PersonForLineJump.id,
        status: "waiting",
      })
    ).error;
    expect(ljWaitErr).toBeNull();
    const blockedRes = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgSlug}/events/${event2Id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": testIp(5) },
          body: JSON.stringify({
            first_name: "Open",
            last_name: "Jumper",
            email: `jump2-${randomUUID().slice(0, 8)}@example.com`,
            shift_ids: [shift2.id],
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event2Id }) },
    );
    expect(blockedRes.status).toBe(409);
    const blockedJson = (await blockedRes.json()) as { code?: string };
    expect(blockedJson.code).toBe("shift_waitlist_active");

    // Derive active volunteer's manage token from event_manage_tokens row.
    const activePerson = (
      await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", activeEmail)
        .single()
    ).data!;
    const activeTokenRow = (
      await admin
        .from("event_manage_tokens")
        .select("id, key_version")
        .eq("org_id", orgId)
        .eq("event_id", event1Id)
        .eq("person_id", activePerson.id)
        .single()
    ).data!;
    const activeRawToken = deriveVersionedToken({
      purpose: "manage",
      rowId: activeTokenRow.id,
      keyVersion: activeTokenRow.key_version,
      secrets: TEST_TOKEN_SECRETS,
    }).rawToken;

    // Cancel active RSVP via DELETE /api/manage/[token] -> promotes FIFO #1.
    const cancelRes = await manageDelete(
      new NextRequest(`http://localhost:3000/api/manage/${activeRawToken}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shift_id: shift1.id }),
      }),
      { params: Promise.resolve({ token: activeRawToken }) },
    );
    expect(cancelRes.status).toBe(200);

    // FIFO #1 is confirmed with a working manage token and drained waitlist_promoted ICS REQUEST email.
    const w1Person = (
      await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", w1Email)
        .single()
    ).data!;
    const w1Rsvp = (
      await admin
        .from("rsvps")
        .select("id, status")
        .eq("org_id", orgId)
        .eq("shift_id", shift1.id)
        .eq("person_id", w1Person.id)
        .single()
    ).data!;
    expect(w1Rsvp.status).toBe("confirmed");

    const w1Outbox = (
      await admin
        .from("email_outbox")
        .select("id, kind, status")
        .eq("org_id", orgId)
        .eq("person_id", w1Person.id)
        .eq("kind", "waitlist_promoted")
        .single()
    ).data!;
    expect(w1Outbox.status).toBe("sent");

    const promotedEmailPayload = sentEmails.find((e) =>
      Array.isArray(e.to) ? e.to.includes(w1Email) : e.to === w1Email,
    );
    expect(promotedEmailPayload).toBeTruthy();

    const w1TokenRow = (
      await admin
        .from("event_manage_tokens")
        .select("id, key_version")
        .eq("org_id", orgId)
        .eq("event_id", event1Id)
        .eq("person_id", w1Person.id)
        .single()
    ).data!;
    const w1RawToken = deriveVersionedToken({
      purpose: "manage",
      rowId: w1TokenRow.id,
      keyVersion: w1TokenRow.key_version,
      secrets: TEST_TOKEN_SECRETS,
    }).rawToken;
    const w1ManageGet = await manageGet(
      new NextRequest(`http://localhost:3000/api/manage/${w1RawToken}`),
      { params: Promise.resolve({ token: w1RawToken }) },
    );
    expect(w1ManageGet.status).toBe(200);

    // Cancel future series -> FIFO #2 waitlist closed before RSVPs, zero phantom promotions.
    const seriesCancelRes = await seriesCancelPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/event-series/${created.series_id}/cancel`,
        {
          method: "POST",
          jar: adminJar,
          json: { include_detached: false },
        },
      ),
      { params: Promise.resolve({ orgSlug, seriesId: created.series_id }) },
    );
    expect(seriesCancelRes.status).toBe(200);

    const w2Person = (
      await admin
        .from("people")
        .select("id")
        .eq("org_id", orgId)
        .eq("email", w2Email)
        .single()
    ).data!;
    const w2Entry = (
      await admin
        .from("shift_waitlist_entries")
        .select("status")
        .eq("org_id", orgId)
        .eq("shift_id", shift1.id)
        .eq("person_id", w2Person.id)
        .single()
    ).data!;
    expect(w2Entry.status).toBe("cancelled");

    const w2Rsvp = await admin
      .from("rsvps")
      .select("id")
      .eq("org_id", orgId)
      .eq("shift_id", shift1.id)
      .eq("person_id", w2Person.id)
      .maybeSingle();
    expect(w2Rsvp.data).toBeNull();
  });

  it("Journey 2: host link minting, minimal /api/host/[token] roster, check-in, idempotent walk-in, zero overwrite, and revocation", async () => {
    const event = (
      await admin
        .from("events")
        .insert({
          org_id: orgId,
          title: "Host Flow Acceptance Event",
          event_type: "canvass",
          location_type: "in_person",
          visibility: "public",
          status: "published",
        })
        .select("id")
        .single()
    ).data!;
    const shift = (
      await admin
        .from("shifts")
        .insert({
          org_id: orgId,
          event_id: event.id,
          starts_at: futureIso(24),
          ends_at: futureIso(26),
          capacity: 20,
        })
        .select("id")
        .single()
    ).data!;

    const confirmedPerson = makePersonInsert(
      orgId,
      `conf-${randomUUID().slice(0, 8)}@example.com`,
    );
    const cancelledPerson = makePersonInsert(
      orgId,
      `canc-${randomUUID().slice(0, 8)}@example.com`,
    );
    const existingPerson = makePersonInsert(
      orgId,
      `keep-${randomUUID().slice(0, 8)}@example.com`,
    );
    const { error: peopleInsErr } = await admin.from("people").insert([
      { ...confirmedPerson, first_name: "Connie", last_name: "Firm", phone: "+12025550101", notes: "Staff secret note" },
      { ...cancelledPerson, first_name: "Cam", last_name: "Celled", phone: null, notes: "" },
      { ...existingPerson, first_name: "Original", last_name: "Name", phone: "+12025550199", notes: "Do not overwrite" },
    ]);
    expect(peopleInsErr).toBeNull();

    const { data: confirmedRsvpData, error: confirmedRsvpErr } = await admin
      .from("rsvps")
      .insert({
        org_id: orgId,
        event_id: event.id,
        shift_id: shift.id,
        person_id: confirmedPerson.id,
        status: "confirmed",
      })
      .select("id")
      .single();
    expect(confirmedRsvpErr).toBeNull();
    const confirmedRsvp = confirmedRsvpData!;
    const { data: cancelledRsvpData, error: cancelledRsvpErr } = await admin
      .from("rsvps")
      .insert({
        org_id: orgId,
        event_id: event.id,
        shift_id: shift.id,
        person_id: cancelledPerson.id,
        status: "cancelled",
      })
      .select("id")
      .single();
    expect(cancelledRsvpErr).toBeNull();
    const cancelledRsvp = cancelledRsvpData!;

    // Mint host link (raw token returned once, never token_hash).
    const mintRes = await hostsPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/events/${event.id}/hosts`,
        {
          method: "POST",
          jar: organizerJar,
          json: { person_id: supporterPersonId },
        },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event.id }) },
    );
    expect(mintRes.status).toBe(201);
    const mintJson = (await mintRes.json()) as {
      host: Record<string, unknown>;
      token: string;
      host_url: string;
    };
    expect(mintJson.token).toBeTruthy();
    expect(mintJson.host_url).toContain(`/h/${mintJson.token}`);
    expect(JSON.stringify(mintJson)).not.toContain("token_hash");

    const hostId = String(mintJson.host.id);
    const listHostsRes = await hostsGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/events/${event.id}/hosts`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event.id }) },
    );
    expect(listHostsRes.status).toBe(200);
    expect(await listHostsRes.text()).not.toContain("token_hash");

    // GET /api/host/[token] sets privacy headers and returns minimal roster.
    const hostGetRes = await hostRosterGet(
      new NextRequest(`http://localhost:3000/api/host/${mintJson.token}`),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect(hostGetRes.status).toBe(200);
    expect(hostGetRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(hostGetRes.headers.get("Cache-Control")).toBe("no-store");
    const rosterText = await hostGetRes.text();
    expect(rosterText).toContain("Connie");
    expect(rosterText).not.toContain("Celled");
    expect(rosterText).not.toContain(confirmedPerson.email);
    expect(rosterText).not.toContain("+12025550101");
    expect(rosterText).not.toContain("Staff secret note");

    // Mark confirmed RSVP attended.
    const checkInRes = await hostCheckInPost(
      new NextRequest(
        `http://localhost:3000/api/host/${mintJson.token}/check-in`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rsvp_id: confirmedRsvp.id,
            status: "attended",
          }),
        },
      ),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect(checkInRes.status).toBe(200);
    expect(((await checkInRes.json()) as { status: string }).status).toBe(
      "attended",
    );

    // Cancelled RSVP cannot be revived.
    const reviveRes = await hostCheckInPost(
      new NextRequest(
        `http://localhost:3000/api/host/${mintJson.token}/check-in`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rsvp_id: cancelledRsvp.id,
            status: "attended",
          }),
        },
      ),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect(reviveRes.status).toBe(409);

    // Record walk-in with idempotency_key; replay returns 200 without double-counting.
    const wiKey = `wi-${randomUUID()}`;
    const wiBody = {
      shift_id: shift.id,
      first_name: "AttemptedOverwrite",
      last_name: "WalkIn",
      email: existingPerson.email,
      phone: "+12025550111",
      idempotency_key: wiKey,
    };
    const wi1 = await hostWalkInPost(
      new NextRequest(
        `http://localhost:3000/api/host/${mintJson.token}/walk-in`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(wiBody),
        },
      ),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect([200, 201]).toContain(wi1.status);

    const wi2 = await hostWalkInPost(
      new NextRequest(
        `http://localhost:3000/api/host/${mintJson.token}/walk-in`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(wiBody),
        },
      ),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect(wi2.status).toBe(200);

    const hostRow = (
      await admin
        .from("event_hosts")
        .select("walkin_count")
        .eq("id", hostId)
        .single()
    ).data!;
    expect(hostRow.walkin_count).toBe(1);

    // Existing supporter email underwent zero overwrite.
    const keptPerson = (
      await admin
        .from("people")
        .select("first_name, last_name, phone, notes")
        .eq("id", existingPerson.id)
        .single()
    ).data!;
    expect(keptPerson.first_name).toBe("Original");
    expect(keptPerson.last_name).toBe("Name");
    expect(keptPerson.phone).toBe("+12025550199");
    expect(keptPerson.notes).toBe("Do not overwrite");

    // Revoke host token -> subsequent access rejected.
    const revokeRes = await hostDelete(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/events/${event.id}/hosts/${hostId}`,
        { method: "DELETE", jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug, eventId: event.id, hostId }) },
    );
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await hostRosterGet(
      new NextRequest(`http://localhost:3000/api/host/${mintJson.token}`),
      { params: Promise.resolve({ token: mintJson.token }) },
    );
    expect([401, 403, 404, 410]).toContain(afterRevoke.status);
  });

  it("Journey 3: starter segments, touch + follow-up buckets with Platform Admin note redaction, bulk updates, and engagement ladder", async () => {
    const pNew = makePersonInsert(
      orgId,
      `stage-new-${randomUUID().slice(0, 8)}@example.com`,
    );
    const pCore = makePersonInsert(
      orgId,
      `stage-core-${randomUUID().slice(0, 8)}@example.com`,
    );
    await admin.from("people").insert([
      { ...pNew, first_name: "New", last_name: "Person" },
      { ...pCore, first_name: "Core", last_name: "Leader" },
    ]);

    // Give pCore 3 attended shifts so engagement ladder classifies core_leader.
    const ev = (
      await admin
        .from("events")
        .insert({
          org_id: orgId,
          title: "History Event",
          event_type: "canvass",
          location_type: "in_person",
          visibility: "public",
          status: "published",
        })
        .select("id")
        .single()
    ).data!;
    for (let i = 1; i <= 3; i += 1) {
      const sh = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: ev.id,
            starts_at: new Date(Date.now() - i * 86_400_000 * 3).toISOString(),
            ends_at: new Date(Date.now() - i * 86_400_000 * 3 + 7_200_000).toISOString(),
            capacity: 10,
          })
          .select("id")
          .single()
      ).data!;
      await admin.from("rsvps").insert({
        org_id: orgId,
        event_id: ev.id,
        shift_id: sh.id,
        person_id: pCore.id,
        status: "attended",
      });
    }

    // Idempotent starter segment seeding.
    const seed1 = await seedStartersPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/segments/seed-starters`,
        { method: "POST", jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(seed1.status).toBe(200);
    expect(((await seed1.json()) as { inserted_count: number }).inserted_count).toBe(5);

    const seed2 = await seedStartersPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/segments/seed-starters`,
        { method: "POST", jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(seed2.status).toBe(200);
    expect(((await seed2.json()) as { inserted_count: number }).inserted_count).toBe(0);

    // Log touch + overdue follow-up note.
    const touchRes = await touchPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/people/${pNew.id}/touch`,
        {
          method: "POST",
          jar: organizerJar,
          json: {
            title: "Intro call",
            notes: "Left voicemail",
            next_follow_up_at: new Date(Date.now() - 30 * 3600_000).toISOString(),
            next_follow_up_note: "Organizer confidential note",
          },
        },
      ),
      { params: Promise.resolve({ orgSlug, personId: pNew.id }) },
    );
    expect(touchRes.status).toBe(201);

    // Follow-up bucket checks & Platform Admin note redaction.
    const orgOverdue = await followUpsGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/people/follow-ups?bucket=overdue&owner=all`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(orgOverdue.status).toBe(200);
    const orgFollowUps = (
      (await orgOverdue.json()) as {
        follow_ups: Array<{ id: string; next_follow_up_note: string | null }>;
      }
    ).follow_ups;
    expect(
      orgFollowUps.find((r) => r.id === pNew.id)?.next_follow_up_note,
    ).toBe("Organizer confidential note");

    const platOverdue = await followUpsGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/people/follow-ups?bucket=overdue&owner=all`,
        { jar: platformAdminJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(platOverdue.status).toBe(200);
    const platFollowUps = (
      (await platOverdue.json()) as {
        follow_ups: Array<{ id: string; next_follow_up_note: string | null }>;
      }
    ).follow_ups;
    expect(
      platFollowUps.find((r) => r.id === pNew.id)?.next_follow_up_note,
    ).toBeNull();

    // Bulk add_tags + set_follow_up.
    const tag = (
      await admin
        .from("supporter_tags")
        .insert({ org_id: orgId, name: "C3b5 Bulk", slug: "c3b5-bulk" })
        .select("id")
        .single()
    ).data!;

    const bulkTagRes = await bulkPost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/bulk`, {
        method: "POST",
        jar: organizerJar,
        json: {
          person_ids: [pNew.id, pCore.id],
          action: "add_tags",
          tag_ids: [tag.id],
        },
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(bulkTagRes.status).toBe(200);

    const bulkFuRes = await bulkPost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/bulk`, {
        method: "POST",
        jar: organizerJar,
        json: {
          person_ids: [pCore.id],
          action: "set_follow_up",
          next_follow_up_at: futureIso(48),
          next_follow_up_note: "Ask to captain",
        },
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(bulkFuRes.status).toBe(200);

    const upcomingRes = await followUpsGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/people/follow-ups?bucket=upcoming&owner=all`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(
      (
        (await upcomingRes.json()) as {
          follow_ups: Array<{ id: string }>;
        }
      ).follow_ups.some((r) => r.id === pCore.id),
    ).toBe(true);

    // Single-pass engagement ladder in GET /people.
    const peopleRes = await peopleListGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/people?page_size=50`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(peopleRes.status).toBe(200);
    const peopleRows = (
      (await peopleRes.json()) as {
        people: Array<{ person_id: string; engagement_stage: string }>;
      }
    ).people;
    expect(peopleRows.find((r) => r.person_id === pCore.id)?.engagement_stage).toBe(
      "core_leader",
    );
    expect(peopleRows.find((r) => r.person_id === pNew.id)?.engagement_stage).toBe(
      "new",
    );
  });

  it("Journey 4: evergreen /join with Share Kit referral attribution, Action Network CSV export (RBAC/DNC/bounced/formula), roster.csv, and Action Network import round-trip", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockResendAndTurnstile(sentEmails);

    // Provision referral code for linked supporter.
    const refRes = await meReferralPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/me/referral-code`,
        { method: "POST", jar: supporterJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(refRes.status).toBe(200);
    const refJson = (await refRes.json()) as {
      referral_code: string;
      join_url: string;
    };
    expect(refJson.join_url).toContain(`/join?ref=${refJson.referral_code}`);

    // Net-new /join with ref creates supporter & drains join_welcome.
    const joinEmail = `join-${randomUUID().slice(0, 8)}@example.com`;
    const j1 = await joinPost(
      new NextRequest(`http://localhost:3000/api/public/${orgSlug}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: "Grace",
          last_name: "Hopper",
          email: joinEmail,
          email_updates_opt_in: true,
          referral_code: refJson.referral_code,
          turnstile_token: "ok",
        }),
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(j1.status).toBe(200);
    expect(await j1.json()).toEqual({ ok: true });
    expect(
      sentEmails.filter((e) =>
        Array.isArray(e.to) ? e.to.includes(joinEmail) : e.to === joinEmail,
      ),
    ).toHaveLength(1);

    // Existing email /join: identical 200 { ok: true }, zero mutation.
    const j2 = await joinPost(
      new NextRequest(`http://localhost:3000/api/public/${orgSlug}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: "Changed",
          last_name: "Name",
          email: joinEmail,
          email_updates_opt_in: false,
          turnstile_token: "ok",
        }),
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(j2.status).toBe(200);
    expect(await j2.json()).toEqual({ ok: true });
    const joinedRow = (
      await admin
        .from("people")
        .select("first_name, referrer_person_id, broadcast_opt_out")
        .eq("org_id", orgId)
        .eq("email", joinEmail)
        .single()
    ).data!;
    expect(joinedRow.first_name).toBe("Grace");
    expect(joinedRow.referrer_person_id).toBe(supporterPersonId);
    expect(joinedRow.broadcast_opt_out).toBe(false);

    // /me share_kit.recruited_count incremented with zero peer PII.
    const meRes = await meGet(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/me`, {
        jar: supporterJar,
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      share_kit: { referral_code: string; recruited_count: number };
    };
    expect(meJson.share_kit.recruited_count).toBe(1);
    expect(JSON.stringify(meJson.share_kit)).not.toContain(joinEmail);

    // Action Network CSV import preserves action_network external ID and one-way opt-out/bounced flags.
    const anBouncedEmail = `an-b-${randomUUID().slice(0, 8)}@example.com`;
    const anUnsubEmail = `an-u-${randomUUID().slice(0, 8)}@example.com`;
    const anFormulaEmail = `an-f-${randomUUID().slice(0, 8)}@example.com`;
    const dncPerson = makePersonInsert(
      orgId,
      `an-dnc-${randomUUID().slice(0, 8)}@example.com`,
    );
    await admin.from("people").insert({
      ...dncPerson,
      do_not_contact: true,
      do_not_contact_at: new Date().toISOString(),
    });

    const impRes = await importPost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/import`, {
        method: "POST",
        jar: organizerJar,
        json: {
          filename: "action-network-roundtrip.csv",
          idempotency_key: `c3b5-an-${randomUUID()}`,
          conflict_mode: "merge_fill_blanks",
          csv_text: [
            "first_name,last_name,email,phone_number,can2_user_id,email_status",
            `Bounced,Voter,${anBouncedEmail},+12025550131,an-ext-b1,bounced`,
            `Unsub,Voter,${anUnsubEmail},+12025550132,an-ext-u1,unsubscribed`,
            `=CMD(),Tester,${anFormulaEmail},+12025550133,an-ext-f1,subscribed`,
          ].join("\n"),
        },
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(impRes.status).toBe(200);

    const bouncedRow = (
      await admin
        .from("people")
        .select("id, bad_email")
        .eq("org_id", orgId)
        .eq("email", anBouncedEmail)
        .single()
    ).data!;
    expect(bouncedRow.bad_email).toBe(true);

    const extIdRow = (
      await admin
        .from("person_external_ids")
        .select("system, external_id")
        .eq("org_id", orgId)
        .eq("person_id", bouncedRow.id)
        .single()
    ).data!;
    expect(extIdRow.system).toBe("action_network");
    expect(extIdRow.external_id).toBe("an-ext-b1");

    const unsubRow = (
      await admin
        .from("people")
        .select("broadcast_opt_out")
        .eq("org_id", orgId)
        .eq("email", anUnsubEmail)
        .single()
    ).data!;
    expect(unsubRow.broadcast_opt_out).toBe(true);

    // Export RBAC: Platform Admin flat-denied 403 on people.csv and roster.csv.
    const exportEvent = (
      await admin
        .from("events")
        .insert({
          org_id: orgId,
          title: "Roundtrip Export Event",
          event_type: "meeting",
          location_type: "virtual",
          visibility: "public",
          status: "published",
        })
        .select("id")
        .single()
    ).data!;
    expect(
      (
        await peopleCsvGet(
          makeRequest(
            `http://localhost:3000/api/orgs/${orgSlug}/exports/people.csv?format=action_network`,
            { jar: platformAdminJar },
          ),
          { params: Promise.resolve({ orgSlug }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await rosterCsvGet(
          makeRequest(
            `http://localhost:3000/api/orgs/${orgSlug}/events/${exportEvent.id}/roster.csv`,
            { jar: platformAdminJar },
          ),
          { params: Promise.resolve({ orgSlug, eventId: exportEvent.id }) },
        )
      ).status,
    ).toBe(403);

    // Organizer Action Network export excludes DNC, maps bounced/unsubscribed, neutralizes formulas, logs PII-free audit.
    const anCsvRes = await peopleCsvGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/exports/people.csv?format=action_network`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(anCsvRes.status).toBe(200);
    expect(anCsvRes.headers.get("Cache-Control")).toBe("no-store");
    const anCsvText = await anCsvRes.text();
    expect(anCsvText).not.toContain(dncPerson.email);
    expect(anCsvText).toContain(`${anBouncedEmail},`);
    expect(anCsvText).toContain("bounced");
    expect(anCsvText).toContain("unsubscribed");
    expect(anCsvText).toContain("'=CMD()");

    const rosterRes = await rosterCsvGet(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/events/${exportEvent.id}/roster.csv`,
        { jar: organizerJar },
      ),
      { params: Promise.resolve({ orgSlug, eventId: exportEvent.id }) },
    );
    expect(rosterRes.status).toBe(200);

    const { data: exportAudits } = await admin
      .from("audit_log")
      .select("action, metadata")
      .eq("org_id", orgId)
      .eq("action", "people.exported");
    expect(exportAudits?.length).toBeGreaterThanOrEqual(1);
    const auditBlob = JSON.stringify(exportAudits);
    expect(auditBlob).not.toContain(joinEmail);
    expect(auditBlob).not.toContain(anBouncedEmail);
  });
});
