import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PATCH as assignmentPatch } from "@/app/api/orgs/[orgSlug]/people/[personId]/assignment/route";
import {
  DELETE as externalIdDelete,
  PUT as externalIdPut,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/external-ids/route";
import {
  DELETE as referralLinkDelete,
  POST as referralLinkPost,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/referral-link/route";
import { PUT as personTagsPut } from "@/app/api/orgs/[orgSlug]/people/[personId]/tags/route";
import {
  DELETE as segmentDelete,
  PATCH as segmentPatch,
} from "@/app/api/orgs/[orgSlug]/segments/[segmentId]/route";
import {
  GET as segmentsGet,
  POST as segmentsPost,
} from "@/app/api/orgs/[orgSlug]/segments/route";
import { DELETE as tagDelete } from "@/app/api/orgs/[orgSlug]/tags/[tagId]/route";
import {
  GET as tagsGet,
  POST as tagsPost,
} from "@/app/api/orgs/[orgSlug]/tags/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { processDueFollowups } from "@/lib/email/followups";
import { drainSingleOutboxRow } from "@/lib/email/outbox";
import { processDueReminders } from "@/lib/email/reminders";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import * as supabaseServer from "@/lib/supabase/server";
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

function randomIp(): string {
  const oct = () => 1 + Math.floor(Math.random() * 250);
  return `198.51.${oct()}.${oct()}`;
}

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C1.5 Stage C1.5-2: Attribution, Email Suppression & CRM Seam APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgASlug = "";
  let orgAId = "";
  let orgBSlug = "";
  let orgBId = "";
  let suspSlug = "";
  let suspId = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let orgAOrganizer!: { id: string; email: string; jar: CookieJar };
  let orgACallTime!: { id: string; email: string; jar: CookieJar };
  let orgBAdmin!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };

  let person1Id = "";
  let person2Id = "";
  let ownerPersonId = "";
  let supporterPersonId = "";
  let orgBTagId = "";
  let orgBSegmentId = "";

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

  async function insertPerson(orgId: string, first: string, last: string, email?: string) {
    const id = randomUUID();
    const { error } = await admin.from("people").insert({
      id,
      org_id: orgId,
      first_name: first,
      last_name: last,
      email: (email ?? `${first.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`).toLowerCase(),
      notes: "",
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c152-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c152-b-${randomUUID().slice(0, 8)}`;
    suspSlug = `c152-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C1.5-2 Org A", slug: orgASlug, timezone: "America/New_York", status: "active" },
        { name: "C1.5-2 Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" },
        { name: "C1.5-2 Susp", slug: suspSlug, timezone: "America/New_York", status: "suspended", suspended_at: new Date().toISOString() },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    orgBId = orgs.find((o) => o.slug === orgBSlug)!.id;
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, orgBId, suspId);

    const [aU, oU, ctU, bU, sU] = await Promise.all([
      createUser("c152-adma"),
      createUser("c152-orga"),
      createUser("c152-cta"),
      createUser("c152-admb"),
      createUser("c152-supp"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
      { org_id: orgBId, user_id: bU.id, role: "admin", can_call_time: false },
    ]);

    const [aJar, oJar, ctJar, bJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(bU.email),
      signInUserViaMagicLink(sU.email),
    ]);

    await Promise.all([enrollAndVerifyTotp(aJar), enrollAndVerifyTotp(bJar)]);

    adminA = { ...aU, jar: aJar };
    orgAOrganizer = { ...oU, jar: oJar };
    orgACallTime = { ...ctU, jar: ctJar };
    orgBAdmin = { ...bU, jar: bJar };
    supporterUser = { ...sU, jar: sJar };

    person1Id = await insertPerson(orgAId, "Pat", "One");
    person2Id = await insertPerson(orgAId, "Quinn", "Two");
    ownerPersonId = await insertPerson(orgAId, "Olivia", "Owner", oU.email);
    supporterPersonId = await insertPerson(orgAId, "Sam", "Supporter", sU.email);

    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: ownerPersonId, user_id: oU.id },
      { org_id: orgAId, person_id: supporterPersonId, user_id: sU.id },
    ]);

    // Seed an Org B tag & segment for cross-org isolation tests
    const { data: bTag } = await admin
      .from("supporter_tags")
      .insert({ org_id: orgBId, name: "OrgB Tag", slug: "orgb-tag", color: "#5B3E8C" })
      .select("id")
      .single();
    orgBTagId = bTag!.id;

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

  it("wires sanitized attribution on POST /api/public/.../rsvp without failing malformed inputs or self-referrals", async () => {
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "C1.5-2 RSVP Attribution Event",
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

    // Ensure referral code for person1Id
    const refRes = await referralLinkPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, {
        method: "POST",
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(refRes.status).toBe(200);
    const refJson = (await refRes.json()) as {
      referral_code: string;
      referral_url: string;
    };
    const expectedBase = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
    expect(refJson.referral_url).toBe(
      `${expectedBase}/${orgASlug}?ref=${refJson.referral_code}`,
    );

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url === "https://api.resend.com/emails") {
        return new Response(JSON.stringify({ id: `re_c152_${randomUUID()}` }), { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    // 1. New volunteer with referral + oversized/NUL-byte UTMs -> 201
    const volEmail = `c152-vol-${randomUUID().slice(0, 8)}@example.com`;
    const rsvp1 = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${ev!.id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": randomIp() },
          body: JSON.stringify({
            first_name: "Vera",
            last_name: "Vol",
            email: volEmail,
            shift_ids: [sh1!.id],
            turnstile_token: "ok",
            source_code: "door\u0000-" + "s".repeat(120),
            utm_source: "fb\n" + "u".repeat(150),
            utm_medium: "paid",
            utm_campaign: "spring",
            referral_code: refJson.referral_code.toUpperCase(),
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId: ev!.id }) },
    );
    expect(rsvp1.status).toBe(201);

    const { data: volRow1 } = await admin
      .from("people")
      .select("id, source_code, utm_source, referrer_person_id")
      .eq("org_id", orgAId)
      .eq("email", volEmail)
      .single();
    expect(volRow1?.source_code?.length).toBe(64);
    expect(volRow1?.utm_source?.length).toBe(100);
    expect(volRow1?.referrer_person_id).toBe(person1Id);

    // 2. Existing volunteer with non-string / malformed attribution -> 201 & no poisoning
    const rsvp2 = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${ev!.id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": randomIp() },
          body: JSON.stringify({
            first_name: "Vera",
            last_name: "Vol",
            email: volEmail,
            shift_ids: [sh2!.id],
            turnstile_token: "ok",
            source_code: "second-touch",
            utm_source: { bad: true },
            referral_code: "invalid!",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId: ev!.id }) },
    );
    expect(rsvp2.status).toBe(201);

    const { data: volRow2 } = await admin
      .from("people")
      .select("source_code, referrer_person_id")
      .eq("id", volRow1!.id)
      .single();
    expect(volRow2?.source_code).toBe(volRow1?.source_code);
    expect(volRow2?.referrer_person_id).toBe(person1Id);

    const { data: rsvpRow2 } = await admin
      .from("rsvps")
      .select("source_code, utm_source, referrer_person_id")
      .eq("shift_id", sh2!.id)
      .eq("person_id", volRow1!.id)
      .single();
    expect(rsvpRow2?.source_code).toBe("second-touch");
    expect(rsvpRow2?.utm_source).toBeNull();
    expect(rsvpRow2?.referrer_person_id).toBeNull();

    // 3. Self-referral returns 201 and nulls referrer_person_id
    const p1Email = (
      await admin.from("people").select("email").eq("id", person1Id).single()
    ).data!.email;
    const rsvpSelf = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${ev!.id}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": randomIp() },
          body: JSON.stringify({
            first_name: "Pat",
            last_name: "One",
            email: p1Email,
            shift_ids: [sh1!.id],
            turnstile_token: "ok",
            referral_code: refJson.referral_code,
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId: ev!.id }) },
    );
    expect(rsvpSelf.status).toBe(201);
    const { data: selfRow } = await admin
      .from("rsvps")
      .select("referrer_person_id")
      .eq("shift_id", sh1!.id)
      .eq("person_id", person1Id)
      .single();
    expect(selfRow?.referrer_person_id).toBeNull();
  });

  it("enforces send-time do_not_contact and bad_email suppression in reminders/followups while transactional outbox still sends", async () => {
    const emailOrgSlug = `c152-em-${randomUUID().slice(0, 8)}`;
    const { data: emailOrg } = await admin
      .from("orgs")
      .insert({ name: "Email Suppression Org", slug: emailOrgSlug, timezone: "America/New_York", status: "active" })
      .select("id")
      .single();
    createdOrgIds.push(emailOrg!.id);

    await admin.from("org_private_settings").insert({
      org_id: emailOrg!.id,
      contact_email: "ops@example.com",
      post_shift_followups_enabled: true,
    });

    const dncPersonId = await insertPerson(emailOrg!.id, "Dana", "Dnc");
    const badEmailPersonId = await insertPerson(emailOrg!.id, "Ben", "BadEmail");
    await admin
      .from("people")
      .update({ do_not_contact: true, do_not_contact_at: new Date().toISOString() })
      .eq("id", dncPersonId);
    await admin
      .from("people")
      .update({ bad_email: true })
      .eq("id", badEmailPersonId);

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: emailOrg!.id,
        title: "Suppression Test Event",
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();

    const remStart = new Date(Date.now() + 23 * 3600_000).toISOString();
    const remEnd = new Date(Date.now() + 25 * 3600_000).toISOString();
    const fuStart = new Date(Date.now() - 8 * 3600_000).toISOString();
    const fuEnd = new Date(Date.now() - 6 * 3600_000).toISOString();

    const { data: remShift } = await admin
      .from("shifts")
      .insert({ org_id: emailOrg!.id, event_id: ev!.id, starts_at: remStart, ends_at: remEnd, capacity: 10 })
      .select("id")
      .single();
    const { data: fuShift } = await admin
      .from("shifts")
      .insert({ org_id: emailOrg!.id, event_id: ev!.id, starts_at: fuStart, ends_at: fuEnd, capacity: 10 })
      .select("id")
      .single();

    const { data: rsvps } = await admin
      .from("rsvps")
      .insert([
        { org_id: emailOrg!.id, event_id: ev!.id, shift_id: remShift!.id, person_id: dncPersonId, status: "confirmed" },
        { org_id: emailOrg!.id, event_id: ev!.id, shift_id: remShift!.id, person_id: badEmailPersonId, status: "confirmed" },
        { org_id: emailOrg!.id, event_id: ev!.id, shift_id: fuShift!.id, person_id: dncPersonId, status: "attended" },
        { org_id: emailOrg!.id, event_id: ev!.id, shift_id: fuShift!.id, person_id: badEmailPersonId, status: "attended" },
      ])
      .select("id, person_id, shift_id");

    const dncRemRsvp = rsvps!.find((r) => r.person_id === dncPersonId && r.shift_id === remShift!.id)!;
    const badRemRsvp = rsvps!.find((r) => r.person_id === badEmailPersonId && r.shift_id === remShift!.id)!;
    const dncFuRsvp = rsvps!.find((r) => r.person_id === dncPersonId && r.shift_id === fuShift!.id)!;
    const badFuRsvp = rsvps!.find((r) => r.person_id === badEmailPersonId && r.shift_id === fuShift!.id)!;

    // Seed claimed reminder_sends & followup_sends to simulate post-claim flag flip (TOCTOU race)
    const lease = new Date(Date.now() + 300_000).toISOString();
    const { data: remRows, error: remInsErr } = await admin
      .from("reminder_sends")
      .insert([
        { org_id: emailOrg!.id, rsvp_id: dncRemRsvp.id, shift_starts_at: remStart, channel: "email", kind: "24h", status: "claimed", attempt_count: 1, claim_expires_at: lease },
        { org_id: emailOrg!.id, rsvp_id: badRemRsvp.id, shift_starts_at: remStart, channel: "email", kind: "24h", status: "claimed", attempt_count: 1, claim_expires_at: lease },
      ])
      .select("id, org_id, rsvp_id, shift_starts_at, channel, kind, attempt_count, claim_expires_at");
    if (remInsErr) throw remInsErr;

    const todayStr = new Date().toISOString().slice(0, 10);
    const { data: fuRows, error: fuInsErr } = await admin
      .from("followup_sends")
      .insert([
        { org_id: emailOrg!.id, rsvp_id: dncFuRsvp.id, person_id: dncPersonId, event_id: ev!.id, shift_local_date: todayStr, kind: "post_shift_thanks", status: "claimed", attempt_count: 1, claim_expires_at: lease },
        { org_id: emailOrg!.id, rsvp_id: badFuRsvp.id, person_id: badEmailPersonId, event_id: ev!.id, shift_local_date: todayStr, kind: "post_shift_thanks", status: "claimed", attempt_count: 1, claim_expires_at: lease },
      ])
      .select("id, org_id, rsvp_id, person_id, event_id, shift_local_date, kind, attempt_count, claim_expires_at, rendered_payload, payload_frozen_at");
    if (fuInsErr) throw fuInsErr;

    const sendCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.resend.com/")) {
        sendCalls.push(url);
      }
      if (url === "https://api.resend.com/emails") {
        return new Response(JSON.stringify({ id: "re_tx_ok" }), { status: 200 });
      }
      if (url === "https://api.resend.com/emails/batch") {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const wrappedClient = new Proxy(admin, {
      get(target, prop, receiver) {
        if (prop === "rpc") {
          return async (fn: string, args?: Record<string, unknown>) => {
            if (fn === "claim_due_reminders") {
              return { data: remRows, error: null };
            }
            if (fn === "claim_due_followups") {
              return { data: fuRows, error: null };
            }
            return target.rpc(fn as never, args as never);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    vi.spyOn(supabaseServer, "createSupabaseAdminClient").mockReturnValue(wrappedClient);

    const remSummary = await processDueReminders(20);
    expect(remSummary.suppressed).toBe(2);
    expect(remSummary.sent).toBe(0);

    const fuSummary = await processDueFollowups(20, { throttleMs: 0 });
    expect(fuSummary.suppressed).toBe(2);
    expect(fuSummary.sent).toBe(0);
    expect(sendCalls).toEqual([]); // ZERO reminder/followup calls to Resend!

    const { data: remAfter } = await admin
      .from("reminder_sends")
      .select("rsvp_id, status, attempt_count, last_error")
      .eq("org_id", emailOrg!.id);
    expect(remAfter?.find((r) => r.rsvp_id === dncRemRsvp.id)).toMatchObject({
      status: "failed",
      attempt_count: 3,
      last_error: "do_not_contact",
    });
    expect(remAfter?.find((r) => r.rsvp_id === badRemRsvp.id)).toMatchObject({
      status: "failed",
      attempt_count: 3,
      last_error: "bad_email",
    });

    const { data: fuAfter } = await admin
      .from("followup_sends")
      .select("rsvp_id, status, attempt_count, last_error")
      .eq("org_id", emailOrg!.id);
    expect(fuAfter?.find((r) => r.rsvp_id === dncFuRsvp.id)).toMatchObject({
      status: "failed",
      attempt_count: 3,
      last_error: "do_not_contact",
    });
    expect(fuAfter?.find((r) => r.rsvp_id === badFuRsvp.id)).toMatchObject({
      status: "failed",
      attempt_count: 3,
      last_error: "bad_email",
    });

    // Transactional RSVP confirmation in email_outbox STILL sends to do_not_contact person!
    vi.restoreAllMocks();
    const { data: outboxRow, error: obErr } = await admin
      .from("email_outbox")
      .insert({
        org_id: emailOrg!.id,
        person_id: dncPersonId,
        event_id: ev!.id,
        kind: "confirm",
        payload: {
          ics_method: "REQUEST",
          manage_token_id: null,
          shift_ids: [remShift!.id],
          rsvp_ids: [dncRemRsvp.id],
          shifts: [{ shift_id: remShift!.id, sequence: 0, starts_at: remStart, ends_at: remEnd }],
        },
      })
      .select("id")
      .single();
    if (obErr) throw obErr;

    const drained = await drainSingleOutboxRow(outboxRow!.id);
    expect(drained.sent).toBe(1);
    expect(sendCalls).toContain("https://api.resend.com/emails");
  });

  it("handles tags, tag_in_use 409, external IDs financial MFA & conflict, referral rotate/revoke, assignment, and segments RBAC", async () => {
    // Supporter blocked (403) across ALL new routes
    const suppCalls = [
      tagsGet(makeRequest(`/api/orgs/${orgASlug}/tags`, { jar: supporterUser.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      }),
      tagsPost(
        makeRequest(`/api/orgs/${orgASlug}/tags`, { method: "POST", jar: supporterUser.jar, json: { name: "X" } }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      ),
      personTagsPut(
        makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/tags`, { method: "PUT", jar: supporterUser.jar, json: { tag_ids: [] } }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
      ),
      externalIdPut(
        makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/external-ids`, { method: "PUT", jar: supporterUser.jar, json: { system: "van", external_id: "1" } }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
      ),
      referralLinkPost(
        makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, { method: "POST", jar: supporterUser.jar }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
      ),
      assignmentPatch(
        makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/assignment`, { method: "PATCH", jar: supporterUser.jar, json: { owner_person_id: null, next_action_at: null } }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
      ),
      segmentsGet(makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: supporterUser.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      }),
      segmentsPost(
        makeRequest(`/api/orgs/${orgASlug}/segments`, { method: "POST", jar: supporterUser.jar, json: { name: "S", filter_spec: {} } }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      ),
    ];
    for (const res of await Promise.all(suppCalls)) {
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    // Tags: create, assign, reference in segment -> 409 tag_in_use
    const tagRes = await tagsPost(
      makeRequest(`/api/orgs/${orgASlug}/tags`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "Captain Lead", color: "#2e6f5e" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(tagRes.status).toBe(201);
    const tagId = ((await tagRes.json()) as { tag: { id: string } }).tag.id;

    const dupTagRes = await tagsPost(
      makeRequest(`/api/orgs/${orgASlug}/tags`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "Captain Lead" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(dupTagRes.status).toBe(409);

    const setTagsRes = await personTagsPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/tags`, {
        method: "PUT",
        jar: orgAOrganizer.jar,
        json: { tag_ids: [tagId, tagId] },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(setTagsRes.status).toBe(200);
    expect(((await setTagsRes.json()) as { tag_ids: string[] }).tag_ids).toEqual([tagId]);

    // Segments: unknown key & all_including_dnc -> 422
    const badSegKey = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "Bad", filter_spec: { bogus: 1 } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badSegKey.status).toBe(422);

    const badSegDnc = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "BadDnc", filter_spec: { contactable_channel: "all_including_dnc" } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(badSegDnc.status).toBe(422);

    const capSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "Captains", filter_spec: { tag_ids: [tagId] } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(capSegRes.status).toBe(201);
    const capSegId = ((await capSegRes.json()) as { segment: { id: string } }).segment.id;

    // Duplicate segment name (case-insensitive) -> 409
    const dupSeg = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "captains", filter_spec: {} },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(dupSeg.status).toBe(409);

    // Deleting referenced tag -> 409 tag_in_use
    const delInUse = await tagDelete(
      makeRequest(`/api/orgs/${orgASlug}/tags/${tagId}`, { method: "DELETE", jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, tagId }) },
    );
    expect(delInUse.status).toBe(409);
    expect(((await delInUse.json()) as { code: string }).code).toBe("tag_in_use");

    // Financial segment: organizer -> 403 forbidden, call_time aal1 -> 403 mfa_required, admin aal2 -> 201
    const orgFinSeg = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { name: "Donors", filter_spec: { activity_type: "donation_pledge" } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(orgFinSeg.status).toBe(403);
    expect(((await orgFinSeg.json()) as { code: string }).code).toBe("forbidden");

    const ctAal1FinSeg = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: orgACallTime.jar,
        json: { name: "Donors", filter_spec: { activity_type: "donation_pledge" } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(ctAal1FinSeg.status).toBe(403);
    expect(((await ctAal1FinSeg.json()) as { code: string }).code).toBe("mfa_required");

    const admFinSeg = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: adminA.jar,
        json: { name: "Major Donors", filter_spec: { activity_type: "donation_pledge" } },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(admFinSeg.status).toBe(201);
    const finSegId = ((await admFinSeg.json()) as { segment: { id: string; requires_financial_access: boolean } }).segment.id;

    // Non-financial organizer & ct aal1 do NOT see financial segment in GET /segments
    const orgSegList = (await (
      await segmentsGet(makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: orgAOrganizer.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      })
    ).json()) as { segments: Array<{ id: string }> };
    expect(orgSegList.segments.map((s) => s.id)).toEqual([capSegId]);

    // Step up call_time organizer to aal2 -> sees financial segment & can PATCH/DELETE actblue/ngp
    await enrollAndVerifyTotp(orgACallTime.jar);
    const ctAal2SegList = (await (
      await segmentsGet(makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: orgACallTime.jar }), {
        params: Promise.resolve({ orgSlug: orgASlug }),
      })
    ).json()) as { segments: Array<{ id: string }> };
    expect(ctAal2SegList.segments.map((s) => s.id).sort()).toEqual([capSegId, finSegId].sort());

    // Organizer cannot mutate financial segment; non-financial segment delete frees tag
    const orgPatchFin = await segmentPatch(
      makeRequest(`/api/orgs/${orgASlug}/segments/${finSegId}`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: { name: "Hijack", filter_spec: {} },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, segmentId: finSegId }) },
    );
    expect(orgPatchFin.status).toBe(403);

    const delCapSeg = await segmentDelete(
      makeRequest(`/api/orgs/${orgASlug}/segments/${capSegId}`, { method: "DELETE", jar: orgAOrganizer.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, segmentId: capSegId }) },
    );
    expect(delCapSeg.status).toBe(200);

    const delTagNow = await tagDelete(
      makeRequest(`/api/orgs/${orgASlug}/tags/${tagId}`, { method: "DELETE", jar: orgAOrganizer.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, tagId }) },
    );
    expect(delTagNow.status).toBe(200);

    // External IDs: van ok for organizer; duplicate returns generic 409 external_id_conflict; actblue/ngp gated
    const van1 = await externalIdPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/external-ids`, {
        method: "PUT",
        jar: orgAOrganizer.jar,
        json: { system: "van", external_id: "VAN-777" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(van1.status).toBe(200);

    const vanConflict = await externalIdPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${person2Id}/external-ids`, {
        method: "PUT",
        jar: orgAOrganizer.jar,
        json: { system: "van", external_id: "VAN-777" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person2Id }) },
    );
    expect(vanConflict.status).toBe(409);
    const conflictText = await vanConflict.text();
    expect(conflictText).toContain("external_id_conflict");
    expect(conflictText).not.toContain(person1Id);

    const orgActBlue = await externalIdPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/external-ids`, {
        method: "PUT",
        jar: orgAOrganizer.jar,
        json: { system: "actblue", external_id: "AB-111" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(orgActBlue.status).toBe(403);

    const ctActBlue = await externalIdPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/external-ids`, {
        method: "PUT",
        jar: orgACallTime.jar,
        json: { system: "actblue", external_id: "AB-111" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(ctActBlue.status).toBe(200);

    const ctDelActBlue = await externalIdDelete(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/external-ids?system=actblue`, {
        method: "DELETE",
        jar: orgACallTime.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(ctDelActBlue.status).toBe(200);

    // Referral link: organizer cannot rotate or revoke; admin (aal2) can
    const orgRotate = await referralLinkPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, {
        method: "POST",
        jar: orgAOrganizer.jar,
        json: { rotate: true },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(orgRotate.status).toBe(403);

    const orgRevoke = await referralLinkDelete(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, {
        method: "DELETE",
        jar: orgAOrganizer.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(orgRevoke.status).toBe(403);

    const admRotate = await referralLinkPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, {
        method: "POST",
        jar: adminA.jar,
        json: { rotate: true },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(admRotate.status).toBe(200);

    const admRevoke = await referralLinkDelete(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/referral-link`, {
        method: "DELETE",
        jar: adminA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(admRevoke.status).toBe(200);
    expect(((await admRevoke.json()) as { referral_code: null }).referral_code).toBeNull();

    // Assignment: staff-linked owner succeeds without token hashes; supporter owner rejected 422; suspended 403
    const assignOk = await assignmentPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/assignment`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: { owner_person_id: ownerPersonId, next_action_at: "2027-01-10", pipeline_stage: "active" },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(assignOk.status).toBe(200);
    const assignText = await assignOk.text();
    expect(assignText).not.toContain("unsubscribe_token_hash");

    const assignNonStaff = await assignmentPatch(
      makeRequest(`/api/orgs/${orgASlug}/people/${person1Id}/assignment`, {
        method: "PATCH",
        jar: orgAOrganizer.jar,
        json: { owner_person_id: supporterPersonId, next_action_at: null },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: person1Id }) },
    );
    expect(assignNonStaff.status).toBe(422);

    const suspAssign = await assignmentPatch(
      makeRequest(`/api/orgs/${suspSlug}/people/${person1Id}/assignment`, {
        method: "PATCH",
        jar: adminA.jar,
        json: { owner_person_id: null, next_action_at: null },
      }),
      { params: Promise.resolve({ orgSlug: suspSlug, personId: person1Id }) },
    );
    expect(suspAssign.status).toBe(403);

    // Cross-org isolation: Org A admin cannot delete Org B tag or segment
    const crossTagDel = await tagDelete(
      makeRequest(`/api/orgs/${orgASlug}/tags/${orgBTagId}`, { method: "DELETE", jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, tagId: orgBTagId }) },
    );
    expect(crossTagDel.status).toBe(404);

    const crossSegDel = await segmentDelete(
      makeRequest(`/api/orgs/${orgASlug}/segments/${orgBSegmentId}`, { method: "DELETE", jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug, segmentId: orgBSegmentId }) },
    );
    expect(crossSegDel.status).toBe(404);

    const crossOrgSlug = await segmentsGet(
      makeRequest(`/api/orgs/${orgBSlug}/segments`, { jar: adminA.jar }),
      { params: Promise.resolve({ orgSlug: orgBSlug }) },
    );
    expect(crossOrgSlug.status).toBe(403);
    void orgBAdmin;
  });
});
