import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  GET as meGet,
  PATCH as mePatch,
} from "@/app/api/orgs/[orgSlug]/me/route";
import { POST as meCancelPost } from "@/app/api/orgs/[orgSlug]/me/rsvps/[rsvpId]/cancel/route";
import { POST as meReschedulePost } from "@/app/api/orgs/[orgSlug]/me/rsvps/[rsvpId]/reschedule/route";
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

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

describe("Batch C3a Stage C3a-4: /me Supporter Self-Service APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const realFetch = globalThis.fetch;
  const prevFromAddress = process.env.EMAIL_FROM_ADDRESS;

  let orgAId = "";
  let orgASlug = "";
  let suspId = "";
  let suspSlug = "";

  let supporter!: { id: string; email: string; personId: string; jar: CookieJar };
  let unlinkedStaff!: { id: string; email: string; jar: CookieJar };
  let otherOrgUser!: { id: string; email: string; jar: CookieJar };
  let suspSupporter!: { id: string; email: string; personId: string; jar: CookieJar };

  let pubEventId = "";
  let draftEventId = "";
  let shift1Id = "";
  let shift2Id = "";
  let fullShiftId = "";
  let cancelledShiftId = "";
  let pastShiftId = "";
  let draftEventShiftId = "";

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

  function mockResendFetch() {
    const sent: Array<{ subject: string; to: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.resend.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { subject: string; to: string };
        sent.push({ subject: body.subject, to: body.to });
        return Promise.resolve(
          new Response(JSON.stringify({ id: `re_me_${randomUUID()}` }), { status: 200 }),
        );
      }
      return realFetch(input as RequestInfo | URL, init);
    });
    return sent;
  }

  beforeAll(async () => {
    process.env.EMAIL_FROM_ADDRESS = "Taro Portal <updates@tarocampaign.org>";
    orgASlug = `c3a4-a-${randomUUID().slice(0, 8)}`;
    suspSlug = `c3a4-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        {
          name: "C3a4 Org A",
          slug: orgASlug,
          timezone: "America/New_York",
          brand_color: "#5B3E8C",
          status: "active",
        },
        {
          name: "C3a4 Suspended",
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
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, suspId);

    const [supU, staffU, otherU, suspU] = await Promise.all([
      createUser("c3a4-sup"),
      createUser("c3a4-staff"),
      createUser("c3a4-other"),
      createUser("c3a4-susp"),
    ]);

    await admin.from("memberships").insert({
      org_id: orgAId,
      user_id: staffU.id,
      role: "organizer",
      can_call_time: false,
    });

    const supPersonId = randomUUID();
    const suspPersonId = randomUUID();
    const fillerPersonId = randomUUID();

    await admin.from("people").insert([
      {
        id: supPersonId,
        org_id: orgAId,
        first_name: "Ada",
        last_name: "Lovelace",
        email: supU.email,
        phone: "+12025550101",
        bad_phone: true,
        notes: "SECRET_STAFF_NOTE",
        do_not_contact: false,
        do_not_contact_at: null,
        do_not_call: false,
        do_not_call_at: null,
        reminders_opt_out: false,
        broadcast_opt_out: false,
        broadcast_opt_out_at: null,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(supPersonId),
      },
      {
        id: fillerPersonId,
        org_id: orgAId,
        first_name: "Filler",
        last_name: "Cap",
        email: `filler-${randomUUID().slice(0, 6)}@example.com`,
        phone: null,
        bad_phone: false,
        notes: "",
        do_not_contact: false,
        do_not_contact_at: null,
        do_not_call: false,
        do_not_call_at: null,
        reminders_opt_out: false,
        broadcast_opt_out: false,
        broadcast_opt_out_at: null,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(fillerPersonId),
      },
      {
        id: suspPersonId,
        org_id: suspId,
        first_name: "Susp",
        last_name: "User",
        email: suspU.email,
        phone: null,
        bad_phone: false,
        notes: "",
        do_not_contact: false,
        do_not_contact_at: null,
        do_not_call: false,
        do_not_call_at: null,
        reminders_opt_out: false,
        broadcast_opt_out: false,
        broadcast_opt_out_at: null,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(suspPersonId),
      },
    ]);

    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: supPersonId, user_id: supU.id },
      { org_id: suspId, person_id: suspPersonId, user_id: suspU.id },
    ]);

    // Published event + shifts: shift1 (future), shift2 (future open), fullShift (cap=1 full), cancelled, past
    const { data: pubEv } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "Self-Service Canvass",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        address_public: true,
        visibility: "public",
        status: "published",
      })
      .select("id")
      .single();
    pubEventId = pubEv!.id;

    const { data: draftEv } = await admin
      .from("events")
      .insert({
        org_id: orgAId,
        title: "Draft Event",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "200 Main St",
        address_public: true,
        visibility: "public",
        status: "draft",
      })
      .select("id")
      .single();
    draftEventId = draftEv!.id;

    const { data: shifts } = await admin
      .from("shifts")
      .insert([
        { org_id: orgAId, event_id: pubEventId, starts_at: futureIso(24), ends_at: futureIso(26), capacity: 10, status: "active" },
        { org_id: orgAId, event_id: pubEventId, starts_at: futureIso(48), ends_at: futureIso(50), capacity: 10, status: "active" },
        { org_id: orgAId, event_id: pubEventId, starts_at: futureIso(72), ends_at: futureIso(74), capacity: 1, status: "active" },
        { org_id: orgAId, event_id: pubEventId, starts_at: futureIso(96), ends_at: futureIso(98), capacity: 10, status: "cancelled" },
        { org_id: orgAId, event_id: pubEventId, starts_at: futureIso(-24), ends_at: futureIso(-22), capacity: 10, status: "active" },
        { org_id: orgAId, event_id: draftEventId, starts_at: futureIso(24), ends_at: futureIso(26), capacity: 10, status: "active" },
      ])
      .select("id, event_id, capacity, status, starts_at")
      .order("starts_at", { ascending: true });

    const pubActive = shifts!.filter((s) => s.event_id === pubEventId && s.status === "active");
    pastShiftId = pubActive[0]!.id;
    shift1Id = pubActive[1]!.id;
    shift2Id = pubActive[2]!.id;
    fullShiftId = pubActive[3]!.id;
    cancelledShiftId = shifts!.find((s) => s.status === "cancelled")!.id;
    draftEventShiftId = shifts!.find((s) => s.event_id === draftEventId)!.id;

    // Fill fullShiftId to capacity
    await admin.from("rsvps").insert({
      org_id: orgAId,
      event_id: pubEventId,
      shift_id: fullShiftId,
      person_id: fillerPersonId,
      status: "confirmed",
    });

    // Staff-only activity (must NEVER leak in GET /me)
    await admin.from("supporter_activities").insert({
      org_id: orgAId,
      person_id: supPersonId,
      activity_type: "outreach_touch",
      status: "completed",
      occurred_on: "2026-12-01",
      title: "SECRET_INTERNAL_TOUCH",
      notes: "SECRET_ACTIVITY_NOTE",
      visibility: "staff_only",
    });

    const [supJar, staffJar, otherJar, suspJar] = await Promise.all([
      signInUserViaMagicLink(supU.email),
      signInUserViaMagicLink(staffU.email),
      signInUserViaMagicLink(otherU.email),
      signInUserViaMagicLink(suspU.email),
    ]);
    await enrollAndVerifyTotp(staffJar).catch(() => {});

    supporter = { ...supU, personId: supPersonId, jar: supJar };
    unlinkedStaff = { ...staffU, jar: staffJar };
    otherOrgUser = { ...otherU, jar: otherJar };
    suspSupporter = { ...suspU, personId: suspPersonId, jar: suspJar };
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
    if (createdOrgIds.length > 0) {
      await admin.from("orgs").delete().in("id", createdOrgIds);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  it("enforces auth, unlinked, cross-org, and suspended-org guards across /me endpoints", async () => {
    const orgCtx = { params: Promise.resolve({ orgSlug: orgASlug }) };
    const suspCtx = { params: Promise.resolve({ orgSlug: suspSlug }) };
    const rsvpCtx = { params: Promise.resolve({ orgSlug: orgASlug, rsvpId: randomUUID() }) };
    const suspRsvpCtx = { params: Promise.resolve({ orgSlug: suspSlug, rsvpId: randomUUID() }) };

    // Unauthenticated -> 401
    expect((await meGet(makeRequest(`/api/orgs/${orgASlug}/me`), orgCtx)).status).toBe(401);
    expect((await mePatch(makeRequest(`/api/orgs/${orgASlug}/me`, { method: "PATCH", json: { first_name: "X" } }), orgCtx)).status).toBe(401);
    expect((await meCancelPost(makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${randomUUID()}/cancel`, { method: "POST" }), rsvpCtx)).status).toBe(401);
    expect((await meReschedulePost(makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${randomUUID()}/reschedule`, { method: "POST", json: { target_shift_id: shift2Id } }), rsvpCtx)).status).toBe(401);

    // Cross-org / no membership -> 403
    expect((await meGet(makeRequest(`/api/orgs/${orgASlug}/me`, { jar: otherOrgUser.jar }), orgCtx)).status).toBe(403);
    expect((await mePatch(makeRequest(`/api/orgs/${orgASlug}/me`, { method: "PATCH", jar: otherOrgUser.jar, json: { first_name: "X" } }), orgCtx)).status).toBe(403);

    // Unlinked staff -> linked: false on GET, 403 on mutations
    const staffGet = await meGet(makeRequest(`/api/orgs/${orgASlug}/me`, { jar: unlinkedStaff.jar }), orgCtx);
    expect(staffGet.status).toBe(200);
    expect((await staffGet.json()).linked).toBe(false);
    expect((await mePatch(makeRequest(`/api/orgs/${orgASlug}/me`, { method: "PATCH", jar: unlinkedStaff.jar, json: { first_name: "X" } }), orgCtx)).status).toBe(403);
    expect((await meCancelPost(makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${randomUUID()}/cancel`, { method: "POST", jar: unlinkedStaff.jar }), rsvpCtx)).status).toBe(403);

    // Suspended org -> 403 org_suspended on all mutations
    for (const res of [
      await mePatch(makeRequest(`/api/orgs/${suspSlug}/me`, { method: "PATCH", jar: suspSupporter.jar, json: { first_name: "Nope" } }), suspCtx),
      await meCancelPost(makeRequest(`/api/orgs/${suspSlug}/me/rsvps/${randomUUID()}/cancel`, { method: "POST", jar: suspSupporter.jar }), suspRsvpCtx),
      await meReschedulePost(makeRequest(`/api/orgs/${suspSlug}/me/rsvps/${randomUUID()}/reschedule`, { method: "POST", jar: suspSupporter.jar, json: { target_shift_id: shift2Id } }), suspRsvpCtx),
    ]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("org_suspended");
    }
  });

  it("returns strict allowlisted projection, enforces PATCH allowlist, resets bad_phone only on change, and toggles broadcast_opt_out independently", async () => {
    const orgCtx = { params: Promise.resolve({ orgSlug: orgASlug }) };

    const getRes = await meGet(makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporter.jar }), orgCtx);
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    const rawStr = JSON.stringify(getBody);
    expect(rawStr).not.toContain("SECRET_STAFF_NOTE");
    expect(rawStr).not.toContain("SECRET_INTERNAL_TOUCH");
    expect(rawStr).not.toContain("SECRET_ACTIVITY_NOTE");
    expect(rawStr).not.toContain("unsubscribe_token_hash");
    expect(rawStr).not.toContain("bad_phone");
    expect(getBody.profile.phone).toBe("+12025550101");
    expect(getBody.profile.broadcast_opt_out).toBe(false);

    // Disallowed fields rejected with 400
    for (const badPatch of [
      { notes: "hacked" },
      { email: "new@example.com" },
      { do_not_contact: false },
      { bad_phone: false },
    ]) {
      const badRes = await mePatch(
        makeRequest(`/api/orgs/${orgASlug}/me`, { method: "PATCH", jar: supporter.jar, json: badPatch }),
        orgCtx,
      );
      expect(badRes.status).toBe(400);
    }

    // Same phone (different formatting) -> bad_phone MUST remain true
    const samePhoneRes = await mePatch(
      makeRequest(`/api/orgs/${orgASlug}/me`, {
        method: "PATCH",
        jar: supporter.jar,
        json: { phone: "(202) 555-0101" },
      }),
      orgCtx,
    );
    expect(samePhoneRes.status).toBe(200);
    const { data: pSame } = await admin
      .from("people")
      .select("phone, bad_phone")
      .eq("id", supporter.personId)
      .single();
    expect(pSame).toEqual({ phone: "+12025550101", bad_phone: true });

    // Changed phone + profile fields + broadcast_opt_out toggle (leaving reminders_opt_out untouched)
    const updRes = await mePatch(
      makeRequest(`/api/orgs/${orgASlug}/me`, {
        method: "PATCH",
        jar: supporter.jar,
        json: {
          phone: "(202) 555-0199",
          preferred_language: "Spanish",
          availability: ["Weekends", " evenings ", "weekends"],
          interests: ["Canvassing"],
          preferred_contact_method: "sms",
          broadcast_opt_out: true,
        },
      }),
      orgCtx,
    );
    expect(updRes.status).toBe(200);
    const updProfile = (await updRes.json()).profile;
    expect(updProfile.phone).toBe("+12025550199");
    expect(updProfile.availability).toEqual(["weekends", "evenings"]);
    expect(updProfile.broadcast_opt_out).toBe(true);
    expect(updProfile.reminders_opt_out).toBe(false);

    const { data: pChanged } = await admin
      .from("people")
      .select("bad_phone, broadcast_opt_out, broadcast_opt_out_at, reminders_opt_out")
      .eq("id", supporter.personId)
      .single();
    expect(pChanged!.bad_phone).toBe(false);
    expect(pChanged!.broadcast_opt_out).toBe(true);
    expect(pChanged!.broadcast_opt_out_at).not.toBeNull();
    expect(pChanged!.reminders_opt_out).toBe(false);

    // PII-free audit_log entry
    const { data: audits } = await admin
      .from("audit_log")
      .select("action, metadata")
      .eq("org_id", orgAId)
      .eq("action", "supporter.portal_profile_updated")
      .eq("target_id", supporter.personId);
    expect(audits!.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(audits)).not.toContain("+12025550199");
  });

  it("supports upcoming RSVP available_shifts filtering, cancel, reschedule, shift_full, already_rsvped, attended/past guards, and outbox ICS drain", async () => {
    const sentEmails = mockResendFetch();

    // Seed confirmed (shift1), attended (past), and draft-event RSVP
    const { data: rsvps } = await admin
      .from("rsvps")
      .insert([
        { org_id: orgAId, event_id: pubEventId, shift_id: shift1Id, person_id: supporter.personId, status: "confirmed" },
        { org_id: orgAId, event_id: pubEventId, shift_id: pastShiftId, person_id: supporter.personId, status: "attended" },
        { org_id: orgAId, event_id: draftEventId, shift_id: draftEventShiftId, person_id: supporter.personId, status: "confirmed" },
      ])
      .select("id, shift_id");

    const rsvp1Id = rsvps!.find((r) => r.shift_id === shift1Id)!.id;
    const pastRsvpId = rsvps!.find((r) => r.shift_id === pastShiftId)!.id;

    // GET /me upcoming_rsvps only includes published+active+future shift1,
    // and available_shifts excludes current, cancelled, and past shifts
    const getRes = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporter.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    const getData = await getRes.json();
    expect(getData.upcoming_rsvps).toHaveLength(1);
    const availIds = (getData.upcoming_rsvps[0].available_shifts as Array<{ id: string }>).map((s) => s.id);
    expect(availIds).toContain(shift2Id);
    expect(availIds).toContain(fullShiftId);
    expect(availIds).not.toContain(shift1Id);
    expect(availIds).not.toContain(cancelledShiftId);
    expect(availIds).not.toContain(pastShiftId);

    // Reschedule to FULL shift -> 409 shift_full
    const fullRes = await meReschedulePost(
      makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${rsvp1Id}/reschedule`, {
        method: "POST",
        jar: supporter.jar,
        json: { target_shift_id: fullShiftId },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, rsvpId: rsvp1Id }) },
    );
    expect(fullRes.status).toBe(409);
    expect(((await fullRes.json()) as { code: string }).code).toBe("shift_full");

    // Cancel attended/past RSVP -> 409
    const pastCancel = await meCancelPost(
      makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${pastRsvpId}/cancel`, {
        method: "POST",
        jar: supporter.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, rsvpId: pastRsvpId }) },
    );
    expect(pastCancel.status).toBe(409);

    // Reschedule shift1 -> shift2 (happy path + outbox drain)
    const switchRes = await meReschedulePost(
      makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${rsvp1Id}/reschedule`, {
        method: "POST",
        jar: supporter.jar,
        json: { target_shift_id: shift2Id },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, rsvpId: rsvp1Id }) },
    );
    expect(switchRes.status).toBe(200);
    const switchData = (await switchRes.json()) as { new_rsvp_id: string; outbox_id: string };
    expect(switchData.new_rsvp_id).toBeTruthy();

    const { data: rsvpChangedOutbox } = await admin
      .from("email_outbox")
      .select("kind, status")
      .eq("id", switchData.outbox_id)
      .single();
    expect(rsvpChangedOutbox!.kind).toBe("rsvp_changed");

    // Cancel new RSVP (happy path + outbox drain)
    const cancelRes = await meCancelPost(
      makeRequest(`/api/orgs/${orgASlug}/me/rsvps/${switchData.new_rsvp_id}/cancel`, {
        method: "POST",
        jar: supporter.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, rsvpId: switchData.new_rsvp_id }) },
    );
    expect(cancelRes.status).toBe(200);
    const cancelData = (await cancelRes.json()) as { outbox_id: string };

    const { data: rsvpCancelledOutbox } = await admin
      .from("email_outbox")
      .select("kind")
      .eq("id", cancelData.outbox_id)
      .single();
    expect(rsvpCancelledOutbox!.kind).toBe("rsvp_cancelled");
    expect(sentEmails.length).toBeGreaterThanOrEqual(2);
  });
});
