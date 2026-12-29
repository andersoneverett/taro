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
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { PUT as externalIdPut } from "@/app/api/orgs/[orgSlug]/people/[personId]/external-ids/route";
import { POST as referralLinkPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/referral-link/route";
import {
  GET as personGet,
  PATCH as personPatch,
} from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { GET as peopleGet } from "@/app/api/orgs/[orgSlug]/people/route";
import { DELETE as segmentDelete } from "@/app/api/orgs/[orgSlug]/segments/[segmentId]/route";
import {
  GET as segmentsGet,
  POST as segmentsPost,
} from "@/app/api/orgs/[orgSlug]/segments/route";
import { DELETE as tagDelete } from "@/app/api/orgs/[orgSlug]/tags/[tagId]/route";
import { POST as tagsPost } from "@/app/api/orgs/[orgSlug]/tags/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { processDueFollowups } from "@/lib/email/followups";
import { drainSingleOutboxRow } from "@/lib/email/outbox";
import { processDueReminders } from "@/lib/email/reminders";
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

describe("Batch C1.5 Stage C1.5-5: Final Acceptance & Regression Suite", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgAId = "";
  let orgASlug = "";
  let orgBId = "";
  let orgBSlug = "";
  let orgToday = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let organizerA!: { id: string; email: string; jar: CookieJar };
  let callTimeA!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };

  let ownerPersonId = "";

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

  async function createOrg(prefix: string, timezone = "America/New_York") {
    const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
    const { data, error } = await admin
      .from("orgs")
      .insert({
        name: `Acceptance ${slug}`,
        slug,
        timezone,
        status: "active",
      })
      .select("id, slug")
      .single();
    if (error || !data) throw error ?? new Error("createOrg failed");
    createdOrgIds.push(data.id);
    return data;
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    notes?: string;
    doNotContact?: boolean;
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
      phone: params.phone ?? null,
      notes: params.notes ?? "",
      do_not_contact: params.doNotContact ?? false,
      do_not_contact_at: params.doNotContact ? new Date().toISOString() : null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  async function createPublishedEventWithShifts(
    orgId: string,
    title: string,
    shifts: Array<{ startsAt: string; endsAt: string; capacity?: number }>,
  ) {
    const { data: ev, error: evErr } = await admin
      .from("events")
      .insert({
        org_id: orgId,
        title,
        event_type: "canvass",
        location_type: "virtual",
        address_public: false,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    if (evErr || !ev) throw evErr ?? new Error("create event failed");

    const { data: shiftRows, error: shErr } = await admin
      .from("shifts")
      .insert(
        shifts.map((s) => ({
          org_id: orgId,
          event_id: ev.id,
          starts_at: s.startsAt,
          ends_at: s.endsAt,
          capacity: s.capacity ?? 25,
        })),
      )
      .select("id");
    if (shErr || !shiftRows) throw shErr ?? new Error("create shifts failed");

    return { eventId: ev.id, shiftIds: shiftRows.map((s) => s.id) };
  }

  beforeAll(async () => {
    const [orgA, orgB] = await Promise.all([
      createOrg("c155-a"),
      createOrg("c155-b"),
    ]);
    orgAId = orgA.id;
    orgASlug = orgA.slug;
    orgBId = orgB.id;
    orgBSlug = orgB.slug;
    orgToday = formatOrgLocalDate(new Date(), "America/New_York");

    const [aU, oU, ctU, sU] = await Promise.all([
      createUser("c155-adma"),
      createUser("c155-orga"),
      createUser("c155-cta"),
      createUser("c155-supp"),
    ]);

    const { error: mErr } = await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      {
        org_id: orgAId,
        user_id: oU.id,
        role: "organizer",
        can_call_time: false,
      },
      {
        org_id: orgAId,
        user_id: ctU.id,
        role: "organizer",
        can_call_time: true,
      },
    ]);
    if (mErr) throw mErr;

    const [aJar, oJar, ctJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await enrollAndVerifyTotp(aJar);

    adminA = { ...aU, jar: aJar };
    organizerA = { ...oU, jar: oJar };
    callTimeA = { ...ctU, jar: ctJar };
    supporterUser = { ...sU, jar: sJar };

    ownerPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Olivia",
      lastName: "Owner",
      email: oU.email,
    });
    const { error: paErr } = await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: ownerPersonId,
      user_id: oU.id,
    });
    if (paErr) throw paErr;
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

  it("Journey 1: referral RSVP sets first-touch attribution on new person and never poisons existing person", async () => {
    const [ref1Id, ref2Id] = await Promise.all([
      insertPerson({ orgId: orgAId, firstName: "First", lastName: "Referrer" }),
      insertPerson({
        orgId: orgAId,
        firstName: "Second",
        lastName: "Referrer",
      }),
    ]);

    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      orgAId,
      "C1.5-5 Referral Acceptance Event",
      [
        {
          startsAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
          endsAt: new Date(Date.now() + 2 * 86400_000 + 3600_000).toISOString(),
        },
        {
          startsAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
          endsAt: new Date(Date.now() + 3 * 86400_000 + 3600_000).toISOString(),
        },
      ],
    );
    const [sh1, sh2] = shiftIds;

    const expectedBase = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");

    const ref1Res = await referralLinkPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${ref1Id}/referral-link`, {
        method: "POST",
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: ref1Id }) },
    );
    expect(ref1Res.status).toBe(200);
    const ref1Body = (await ref1Res.json()) as {
      referral_code: string;
      referral_url: string;
    };
    expect(ref1Body.referral_code).toMatch(/^[a-z0-9]{10}$/);
    expect(ref1Body.referral_url).toBe(
      `${expectedBase}/${orgASlug}?ref=${ref1Body.referral_code}`,
    );

    const ref2Res = await referralLinkPost(
      makeRequest(`/api/orgs/${orgASlug}/people/${ref2Id}/referral-link`, {
        method: "POST",
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: ref2Id }) },
    );
    expect(ref2Res.status).toBe(200);
    const ref2Body = (await ref2Res.json()) as {
      referral_code: string;
      referral_url: string;
    };
    expect(ref2Body.referral_code).toMatch(/^[a-z0-9]{10}$/);
    expect(ref2Body.referral_url).toBe(
      `${expectedBase}/${orgASlug}?ref=${ref2Body.referral_code}`,
    );

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
          });
        }
        if (url === "https://api.resend.com/emails") {
          return new Response(JSON.stringify({ id: `re_j1_${randomUUID()}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const newEmail = `j1-vol-${randomUUID().slice(0, 8)}@example.com`;
    const rsvp1 = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${eventId}/rsvp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": randomIp(),
          },
          body: JSON.stringify({
            first_name: "Nora",
            last_name: "New",
            email: newEmail,
            shift_ids: [sh1],
            turnstile_token: "ok",
            referral_code: ref1Body.referral_code,
            source_code: "canvass-launch",
            utm_source: "sms",
            utm_medium: "p2p",
            utm_campaign: "week1",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId }) },
    );
    expect(rsvp1.status).toBe(201);

    const { data: personAfter1 } = await admin
      .from("people")
      .select(
        "id, referrer_person_id, source_code, utm_source, utm_medium, utm_campaign",
      )
      .eq("org_id", orgAId)
      .eq("email", newEmail)
      .single();
    expect(personAfter1).toMatchObject({
      referrer_person_id: ref1Id,
      source_code: "canvass-launch",
      utm_source: "sms",
      utm_medium: "p2p",
      utm_campaign: "week1",
    });

    const { data: rsvpRow1 } = await admin
      .from("rsvps")
      .select(
        "referrer_person_id, source_code, utm_source, utm_medium, utm_campaign",
      )
      .eq("shift_id", sh1!)
      .eq("person_id", personAfter1!.id)
      .single();
    expect(rsvpRow1).toMatchObject({
      referrer_person_id: ref1Id,
      source_code: "canvass-launch",
      utm_source: "sms",
      utm_medium: "p2p",
      utm_campaign: "week1",
    });

    // Second RSVP for same existing supporter with different referrer & UTMs.
    const rsvp2 = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${eventId}/rsvp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": randomIp(),
          },
          body: JSON.stringify({
            first_name: "Nora",
            last_name: "New",
            email: newEmail,
            shift_ids: [sh2],
            turnstile_token: "ok",
            referral_code: ref2Body.referral_code,
            source_code: "door-followup",
            utm_source: "email",
            utm_medium: "newsletter",
            utm_campaign: "week2",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId }) },
    );
    expect(rsvp2.status).toBe(201);

    const { data: personAfter2 } = await admin
      .from("people")
      .select(
        "referrer_person_id, source_code, utm_source, utm_medium, utm_campaign",
      )
      .eq("id", personAfter1!.id)
      .single();
    expect(personAfter2).toMatchObject({
      referrer_person_id: ref1Id,
      source_code: "canvass-launch",
      utm_source: "sms",
      utm_medium: "p2p",
      utm_campaign: "week1",
    });

    const { data: rsvpRow2 } = await admin
      .from("rsvps")
      .select(
        "referrer_person_id, source_code, utm_source, utm_medium, utm_campaign",
      )
      .eq("shift_id", sh2!)
      .eq("person_id", personAfter1!.id)
      .single();
    expect(rsvpRow2).toMatchObject({
      referrer_person_id: ref2Id,
      source_code: "door-followup",
      utm_source: "email",
      utm_medium: "newsletter",
      utm_campaign: "week2",
    });
  });

  it("Journey 2: self-referral and oversized/control-char UTMs succeed cleanly without failing RSVP", async () => {
    const selfEmail = `j2-self-${randomUUID().slice(0, 8)}@example.com`;
    const selfPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Self",
      lastName: "Ref",
      email: selfEmail,
    });

    const refRes = await referralLinkPost(
      makeRequest(
        `/api/orgs/${orgASlug}/people/${selfPersonId}/referral-link`,
        { method: "POST", jar: organizerA.jar },
      ),
      {
        params: Promise.resolve({ orgSlug: orgASlug, personId: selfPersonId }),
      },
    );
    expect(refRes.status).toBe(200);
    const { referral_code } = (await refRes.json()) as {
      referral_code: string;
    };

    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      orgAId,
      "C1.5-5 Self-Referral Resilience Event",
      [
        {
          startsAt: new Date(Date.now() + 4 * 86400_000).toISOString(),
          endsAt: new Date(Date.now() + 4 * 86400_000 + 3600_000).toISOString(),
        },
      ],
    );
    const sh1 = shiftIds[0]!;

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
          });
        }
        if (url === "https://api.resend.com/emails") {
          return new Response(JSON.stringify({ id: `re_j2_${randomUUID()}` }), {
            status: 200,
          });
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const rsvpRes = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${orgASlug}/events/${eventId}/rsvp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": randomIp(),
          },
          body: JSON.stringify({
            first_name: "Self",
            last_name: "Ref",
            email: selfEmail,
            shift_ids: [sh1],
            turnstile_token: "ok",
            referral_code,
            source_code: "self\u0007\n\r\t-" + "a".repeat(120),
            utm_source: "src\u0000\n" + "b".repeat(150),
            utm_medium: "med\r\t" + "c".repeat(150),
            utm_campaign: "cmp\u0007" + "d".repeat(150),
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: orgASlug, eventId }) },
    );
    expect(rsvpRes.status).toBe(201);

    const { data: personRow } = await admin
      .from("people")
      .select("referrer_person_id")
      .eq("id", selfPersonId)
      .single();
    expect(personRow?.referrer_person_id).toBeNull();

    const { data: rsvpRow } = await admin
      .from("rsvps")
      .select(
        "referrer_person_id, source_code, utm_source, utm_medium, utm_campaign",
      )
      .eq("shift_id", sh1)
      .eq("person_id", selfPersonId)
      .single();
    expect(rsvpRow?.referrer_person_id).toBeNull();
    expect((rsvpRow?.source_code ?? "").length).toBeLessThanOrEqual(64);
    expect((rsvpRow?.utm_source ?? "").length).toBeLessThanOrEqual(100);
    expect((rsvpRow?.utm_medium ?? "").length).toBeLessThanOrEqual(100);
    expect((rsvpRow?.utm_campaign ?? "").length).toBeLessThanOrEqual(100);
    const controlCharRe = /[\u0000-\u001f\u007f]/;
    for (const val of [
      rsvpRow?.source_code,
      rsvpRow?.utm_source,
      rsvpRow?.utm_medium,
      rsvpRow?.utm_campaign,
    ]) {
      expect(val).not.toBeNull();
      expect(controlCharRe.test(val!)).toBe(false);
    }
  });

  it("Journey 3: do_not_contact suppresses reminders & follow-ups while transactional confirmation still sends", async () => {
    const dncOrg = await createOrg("c155-dnc");
    await admin.from("org_private_settings").insert({
      org_id: dncOrg.id,
      contact_email: "ops@example.com",
      post_shift_followups_enabled: true,
    });

    const dncEmail = `j3-dnc-${randomUUID().slice(0, 8)}@example.com`;
    const dncPersonId = await insertPerson({
      orgId: dncOrg.id,
      firstName: "Dana",
      lastName: "NoContact",
      email: dncEmail,
    });

    await admin.from("memberships").insert({
      org_id: dncOrg.id,
      user_id: adminA.id,
      role: "admin",
      can_call_time: false,
    });

    const patchRes = await personPatch(
      makeRequest(`/api/orgs/${dncOrg.slug}/people/${dncPersonId}`, {
        method: "PATCH",
        jar: adminA.jar,
        json: {
          first_name: "Dana",
          last_name: "NoContact",
          do_not_contact: true,
        },
      }),
      { params: Promise.resolve({ orgSlug: dncOrg.slug, personId: dncPersonId }) },
    );
    expect(patchRes.status).toBe(200);

    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      dncOrg.id,
      "C1.5-5 DNC Suppression Event",
      [
        {
          // futureShift (+5 days) for transactional confirmation
          startsAt: new Date(Date.now() + 5 * 86400_000).toISOString(),
          endsAt: new Date(Date.now() + 5 * 86400_000 + 3600_000).toISOString(),
        },
        {
          // remShift (+23h to +25h) inside 24h reminder window
          startsAt: new Date(Date.now() + 23 * 3600_000).toISOString(),
          endsAt: new Date(Date.now() + 25 * 3600_000).toISOString(),
        },
        {
          // fuShift (-8h to -6h) eligible for post-shift follow-up
          startsAt: new Date(Date.now() - 8 * 3600_000).toISOString(),
          endsAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
        },
      ],
    );
    const [futureShift, remShift, fuShift] = shiftIds;

    const settledUpdatedAt = new Date(Date.now() - 45 * 60_000).toISOString();
    const { error: rsvpSeedErr } = await admin.from("rsvps").insert([
      {
        org_id: dncOrg.id,
        event_id: eventId,
        shift_id: remShift!,
        person_id: dncPersonId,
        status: "confirmed",
        updated_at: settledUpdatedAt,
      },
      {
        org_id: dncOrg.id,
        event_id: eventId,
        shift_id: fuShift!,
        person_id: dncPersonId,
        status: "attended",
        updated_at: settledUpdatedAt,
      },
    ]);
    if (rsvpSeedErr) throw rsvpSeedErr;

    const sentPayloads: Array<{ url: string; recipients: string[] }> = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
          });
        }
        if (url === "https://api.resend.com/emails") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            to?: string | string[];
          };
          const to = Array.isArray(body.to)
            ? body.to
            : body.to
              ? [body.to]
              : [];
          sentPayloads.push({ url, recipients: to });
          return new Response(JSON.stringify({ id: `re_j3_${randomUUID()}` }), {
            status: 200,
          });
        }
        if (url === "https://api.resend.com/emails/batch") {
          const body = JSON.parse(String(init?.body ?? "[]")) as Array<{
            to?: string | string[];
          }>;
          const recipients = body.flatMap((m) =>
            Array.isArray(m.to) ? m.to : m.to ? [m.to] : [],
          );
          sentPayloads.push({ url, recipients });
          return new Response(
            JSON.stringify({
              data: body.map(() => ({ id: `re_j3_b_${randomUUID()}` })),
            }),
            { status: 200 },
          );
        }
        return originalFetch(input, init);
      },
    ) as typeof fetch;

    const rsvpRes = await rsvpPost(
      new NextRequest(
        `http://localhost:3000/api/public/${dncOrg.slug}/events/${eventId}/rsvp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": randomIp(),
          },
          body: JSON.stringify({
            first_name: "Dana",
            last_name: "NoContact",
            email: dncEmail,
            shift_ids: [futureShift],
            turnstile_token: "ok",
          }),
        },
      ),
      { params: Promise.resolve({ orgSlug: dncOrg.slug, eventId }) },
    );
    expect(rsvpRes.status).toBe(201);

    const { data: outboxRow } = await admin
      .from("email_outbox")
      .select("id, status")
      .eq("org_id", dncOrg.id)
      .eq("person_id", dncPersonId)
      .eq("kind", "confirm")
      .order("created_at", { ascending: false })
      .limit(1)
      .single();
    expect(outboxRow).not.toBeNull();

    if (outboxRow!.status !== "sent") {
      await drainSingleOutboxRow(outboxRow!.id);
    }

    const { data: afterDrain } = await admin
      .from("email_outbox")
      .select("status")
      .eq("id", outboxRow!.id)
      .single();
    expect(afterDrain?.status).toBe("sent");
    expect(
      sentPayloads.some(
        (p) =>
          p.url === "https://api.resend.com/emails" &&
          p.recipients.some((r) => r.toLowerCase() === dncEmail),
      ),
    ).toBe(true);

    // Now verify reminders and follow-ups suppress this DNC supporter completely.
    sentPayloads.length = 0;

    await processDueReminders(50);
    await processDueFollowups(50, { throttleMs: 0 });

    const { data: remRows } = await admin
      .from("reminder_sends")
      .select("id")
      .eq("org_id", dncOrg.id);
    const { data: fuRows } = await admin
      .from("followup_sends")
      .select("id")
      .eq("org_id", dncOrg.id);

    expect(remRows ?? []).toHaveLength(0);
    expect(fuRows ?? []).toHaveLength(0);
    expect(
      sentPayloads.some((p) =>
        p.recipients.some((r) => r.toLowerCase() === dncEmail),
      ),
    ).toBe(false);
  });

  it("Journey 4: enforces financial isolation across saved segments, actblue/ngp external IDs, and pledged-vs-fulfilled totals", async () => {
    const donorId = await insertPerson({
      orgId: orgAId,
      firstName: "Dev",
      lastName: "Donor",
    });

    const { error: actErr } = await admin.from("supporter_activities").insert([
      {
        org_id: orgAId,
        person_id: donorId,
        activity_type: "donation_pledge",
        status: "planned",
        occurred_on: orgToday,
        fulfilled_on: null,
        title: "Planned Pledge",
        notes: "",
        amount_cents: 15000,
        visibility: "staff_only",
        created_by: adminA.id,
      },
      {
        org_id: orgAId,
        person_id: donorId,
        activity_type: "donation_pledge",
        status: "completed",
        occurred_on: orgToday,
        fulfilled_on: orgToday,
        title: "Fulfilled Pledge",
        notes: "",
        amount_cents: 25000,
        visibility: "staff_only",
        created_by: adminA.id,
      },
    ]);
    if (actErr) throw actErr;

    const { error: extErr } = await admin.from("person_external_ids").insert([
      {
        org_id: orgAId,
        person_id: donorId,
        system: "van",
        external_id: `van-j4-${randomUUID().slice(0, 6)}`,
      },
      {
        org_id: orgAId,
        person_id: donorId,
        system: "actblue",
        external_id: `ab-j4-${randomUUID().slice(0, 6)}`,
      },
      {
        org_id: orgAId,
        person_id: donorId,
        system: "ngp",
        external_id: `ngp-j4-${randomUUID().slice(0, 6)}`,
      },
    ]);
    if (extErr) throw extErr;

    const finSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          name: `J4 Donors ${randomUUID().slice(0, 6)}`,
          filter_spec: { activity_type: "donation_pledge" },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(finSegRes.status).toBe(201);
    const finSegId = (
      (await finSegRes.json()) as { segment: { id: string } }
    ).segment.id;

    // 1. Plain organizer (aal1)
    {
      const [dirRes, segRes, profRes, putRes] = await Promise.all([
        peopleGet(
          makeRequest(`/api/orgs/${orgASlug}/people`, { jar: organizerA.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        segmentsGet(
          makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: organizerA.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        personGet(
          makeRequest(`/api/orgs/${orgASlug}/people/${donorId}`, {
            jar: organizerA.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
        ),
        externalIdPut(
          makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/external-ids`, {
            method: "PUT",
            jar: organizerA.jar,
            json: { system: "actblue", external_id: "ab-blocked-org" },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
        ),
      ]);

      const dirJson = (await dirRes.json()) as {
        summary: {
          pledged_donors: number | null;
          fulfilled_donors: number | null;
          pledged_total_cents: number | null;
          fulfilled_total_cents: number | null;
        };
      };
      expect(dirJson.summary.pledged_donors).toBeNull();
      expect(dirJson.summary.fulfilled_donors).toBeNull();
      expect(dirJson.summary.pledged_total_cents).toBeNull();
      expect(dirJson.summary.fulfilled_total_cents).toBeNull();

      const segJson = (await segRes.json()) as {
        segments: Array<{ id: string }>;
      };
      expect(segJson.segments.some((s) => s.id === finSegId)).toBe(false);

      const profJson = (await profRes.json()) as {
        external_ids: Array<{ system: string }>;
        activities: Array<{ activity_type: string }>;
      };
      expect(profJson.external_ids.map((e) => e.system)).toEqual(["van"]);
      expect(
        profJson.activities.some((a) => a.activity_type === "donation_pledge"),
      ).toBe(false);

      expect(putRes.status).toBe(403);
    }

    // 2. can_call_time organizer at aal1 (before MFA step-up)
    {
      const [dirRes, segRes, profRes, putRes, finFilterRes] = await Promise.all([
        peopleGet(
          makeRequest(`/api/orgs/${orgASlug}/people`, { jar: callTimeA.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        segmentsGet(
          makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: callTimeA.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        personGet(
          makeRequest(`/api/orgs/${orgASlug}/people/${donorId}`, {
            jar: callTimeA.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
        ),
        externalIdPut(
          makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/external-ids`, {
            method: "PUT",
            jar: callTimeA.jar,
            json: { system: "ngp", external_id: "ngp-blocked-aal1" },
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
        ),
        peopleGet(
          makeRequest(`/api/orgs/${orgASlug}/people?segment_id=${finSegId}`, {
            jar: callTimeA.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
      ]);

      const dirJson = (await dirRes.json()) as {
        summary: {
          pledged_donors: number | null;
          fulfilled_donors: number | null;
          pledged_total_cents: number | null;
          fulfilled_total_cents: number | null;
        };
      };
      expect(dirJson.summary.pledged_donors).toBeNull();
      expect(dirJson.summary.fulfilled_donors).toBeNull();
      expect(dirJson.summary.pledged_total_cents).toBeNull();
      expect(dirJson.summary.fulfilled_total_cents).toBeNull();

      const segJson = (await segRes.json()) as {
        segments: Array<{ id: string }>;
      };
      expect(segJson.segments.some((s) => s.id === finSegId)).toBe(false);

      const profJson = (await profRes.json()) as {
        external_ids: Array<{ system: string }>;
        activities: Array<{ activity_type: string }>;
      };
      expect(profJson.external_ids.map((e) => e.system)).toEqual(["van"]);
      expect(
        profJson.activities.some((a) => a.activity_type === "donation_pledge"),
      ).toBe(false);

      expect(putRes.status).toBe(403);
      expect(finFilterRes.status).toBe(403);
    }

    // 3. Step up can_call_time organizer to aal2 and verify both callTimeA (aal2) and adminA (aal2)
    await enrollAndVerifyTotp(callTimeA.jar);

    for (const actor of [callTimeA, adminA]) {
      const [dirRes, segRes, profRes] = await Promise.all([
        peopleGet(
          makeRequest(`/api/orgs/${orgASlug}/people`, { jar: actor.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        segmentsGet(
          makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: actor.jar }),
          { params: Promise.resolve({ orgSlug: orgASlug }) },
        ),
        personGet(
          makeRequest(`/api/orgs/${orgASlug}/people/${donorId}`, {
            jar: actor.jar,
          }),
          { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
        ),
      ]);

      const dirJson = (await dirRes.json()) as {
        summary: {
          pledged_donors: number | null;
          fulfilled_donors: number | null;
          pledged_total_cents: number | null;
          fulfilled_total_cents: number | null;
        };
      };
      expect(dirJson.summary.pledged_donors).toBeGreaterThanOrEqual(1);
      expect(dirJson.summary.fulfilled_donors).toBeGreaterThanOrEqual(1);
      expect(dirJson.summary.pledged_total_cents).toBe(15000);
      expect(dirJson.summary.fulfilled_total_cents).toBe(25000);

      const segJson = (await segRes.json()) as {
        segments: Array<{ id: string; match_count: number }>;
      };
      const finSeg = segJson.segments.find((s) => s.id === finSegId);
      expect(finSeg).toBeDefined();
      expect(finSeg!.match_count).toBeGreaterThanOrEqual(1);

      const profJson = (await profRes.json()) as {
        external_ids: Array<{ system: string }>;
        activities: Array<{ activity_type: string }>;
      };
      expect(profJson.external_ids.map((e) => e.system).sort()).toEqual([
        "actblue",
        "ngp",
        "van",
      ]);
      expect(
        profJson.activities.filter((a) => a.activity_type === "donation_pledge")
          .length,
      ).toBe(2);
    }

    const ctPutOk = await externalIdPut(
      makeRequest(`/api/orgs/${orgASlug}/people/${donorId}/external-ids`, {
        method: "PUT",
        jar: callTimeA.jar,
        json: { system: "actblue", external_id: `ab-updated-${randomUUID().slice(0, 6)}` },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, personId: donorId }) },
    );
    expect(ctPutOk.status).toBe(200);
  });

  it("Journey 5: /api/orgs/[orgSlug]/me strictly allowlists fields and leaks zero C1.5 CRM data", async () => {
    const portalPersonId = randomUUID();
    const { error: pErr } = await admin.from("people").insert({
      id: portalPersonId,
      org_id: orgAId,
      first_name: "Maya",
      last_name: "Portal",
      email: supporterUser.email,
      phone: "+15551239999",
      notes: "SENTINEL_PEOPLE_NOTES",
      source_code: "SENTINEL_SRC",
      utm_source: "SENTINEL_UTM_SRC",
      utm_medium: "SENTINEL_UTM_MED",
      utm_campaign: "SENTINEL_UTM_CMP",
      referral_code: "sentref123",
      ward_precinct: "SENTINEL_WARD",
      preferred_language: "es",
      skills: ["SENTINEL_SKILL"],
      availability: ["weekends"],
      interests: ["canvassing"],
      owner_person_id: ownerPersonId,
      next_action_at: orgToday,
      pipeline_stage: "prospect",
      do_not_call: true,
      do_not_call_at: new Date().toISOString(),
      do_not_contact: true,
      do_not_contact_at: new Date().toISOString(),
      bad_email: true,
      bad_phone: true,
      preferred_contact_method: "sms",
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(portalPersonId),
    });
    if (pErr) throw pErr;

    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: portalPersonId,
      user_id: supporterUser.id,
    });

    const { data: tagRow } = await admin
      .from("supporter_tags")
      .insert({
        org_id: orgAId,
        name: "SENTINEL_TAG",
        slug: `sentinel-tag-${randomUUID().slice(0, 6)}`,
        color: "#5B3E8C",
      })
      .select("id")
      .single();
    await admin.from("person_tags").insert({
      org_id: orgAId,
      person_id: portalPersonId,
      tag_id: tagRow!.id,
    });

    await admin.from("person_external_ids").insert([
      {
        org_id: orgAId,
        person_id: portalPersonId,
        system: "van",
        external_id: "SENTINEL_VAN_ID",
      },
      {
        org_id: orgAId,
        person_id: portalPersonId,
        system: "actblue",
        external_id: "SENTINEL_ACTBLUE_ID",
      },
    ]);

    await admin.from("supporter_activities").insert([
      {
        org_id: orgAId,
        person_id: portalPersonId,
        activity_type: "outreach_touch",
        status: "completed",
        occurred_on: orgToday,
        title: "SENTINEL_STAFF_ACTIVITY",
        notes: "SENTINEL_STAFF_ACT_NOTES",
        visibility: "staff_only",
        created_by: adminA.id,
      },
      {
        org_id: orgAId,
        person_id: portalPersonId,
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: orgToday,
        title: "Public Yard Sign",
        notes: "SENTINEL_VISIBLE_ACT_NOTES",
        visibility: "supporter_visible",
        created_by: adminA.id,
      },
    ]);

    const res = await meGet(
      makeRequest(`/api/orgs/${orgASlug}/me`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const json = (await res.json()) as {
      linked: boolean;
      profile: Record<string, unknown>;
      activities: Array<Record<string, unknown>>;
    };
    expect(json.linked).toBe(true);
    expect(Object.keys(json.profile).sort()).toEqual([
      "availability",
      "broadcast_opt_out",
      "created_at",
      "email",
      "first_name",
      "id",
      "interests",
      "last_name",
      "phone",
      "preferred_contact_method",
      "preferred_language",
      "reminders_opt_out",
    ]);
    expect(json.activities).toHaveLength(1);
    expect(json.activities[0]?.title).toBe("Public Yard Sign");
    expect("notes" in json.activities[0]!).toBe(false);

    const raw = JSON.stringify(json);
    for (const forbidden of [
      "SENTINEL_PEOPLE_NOTES",
      "SENTINEL_SRC",
      "SENTINEL_UTM_SRC",
      "SENTINEL_UTM_MED",
      "SENTINEL_UTM_CMP",
      "sentref123",
      "SENTINEL_WARD",
      "SENTINEL_SKILL",
      "SENTINEL_TAG",
      "SENTINEL_VAN_ID",
      "SENTINEL_ACTBLUE_ID",
      "SENTINEL_STAFF_ACTIVITY",
      "SENTINEL_STAFF_ACT_NOTES",
      "SENTINEL_VISIBLE_ACT_NOTES",
      "unsubscribe_token_hash",
      "owner_person_id",
      "pipeline_stage",
      "do_not_call",
      "do_not_contact",
      "bad_email",
      "bad_phone",
      "source_code",
      "utm_source",
      "referral_code",
      "ward_precinct",
      "external_ids",
      "tags",
    ]) {
      expect(raw).not.toContain(forbidden);
    }
  });

  it("Journey 6: missing and cross-org tag_id fail closed (0 rows) and tag_in_use returns 409", async () => {
    // Create Org B tag (via admin client directly since adminA has no Org B membership)
    const { data: orgBTag, error: bTagErr } = await admin
      .from("supporter_tags")
      .insert({
        org_id: orgBId,
        name: "OrgB Only Tag",
        slug: `orgb-only-${randomUUID().slice(0, 6)}`,
        color: "#5B3E8C",
      })
      .select("id")
      .single();
    if (bTagErr || !orgBTag) throw bTagErr ?? new Error("orgB tag failed");
    const orgBTagId = orgBTag.id;
    const missingTagId = randomUUID();

    // Ensure Org B slug is referenced so unused var never flags
    expect(orgBSlug.length).toBeGreaterThan(0);

    // Filter directory directly by cross-org and missing tag_ids
    for (const tagId of [orgBTagId, missingTagId]) {
      const res = await peopleGet(
        makeRequest(`/api/orgs/${orgASlug}/people?tag_ids=${tagId}`, {
          jar: organizerA.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { people: unknown[] };
      expect(body.people).toHaveLength(0);
    }

    // Create Org A segments referencing cross-org and missing tag IDs
    const crossSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          name: `Cross Org Tag Seg ${randomUUID().slice(0, 6)}`,
          filter_spec: { tag_ids: [orgBTagId] },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(crossSegRes.status).toBe(201);
    const crossSegId = (
      (await crossSegRes.json()) as { segment: { id: string } }
    ).segment.id;

    const missSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          name: `Missing Tag Seg ${randomUUID().slice(0, 6)}`,
          filter_spec: { tag_ids: [missingTagId] },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(missSegRes.status).toBe(201);
    const missSegId = (
      (await missSegRes.json()) as { segment: { id: string } }
    ).segment.id;

    const listSegRes = await segmentsGet(
      makeRequest(`/api/orgs/${orgASlug}/segments`, { jar: organizerA.jar }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(listSegRes.status).toBe(200);
    const listSegBody = (await listSegRes.json()) as {
      segments: Array<{ id: string; match_count: number }>;
    };
    expect(
      listSegBody.segments.find((s) => s.id === crossSegId)?.match_count,
    ).toBe(0);
    expect(
      listSegBody.segments.find((s) => s.id === missSegId)?.match_count,
    ).toBe(0);

    for (const segId of [crossSegId, missSegId]) {
      const res = await peopleGet(
        makeRequest(`/api/orgs/${orgASlug}/people?segment_id=${segId}`, {
          jar: organizerA.jar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { people: unknown[] };
      expect(body.people).toHaveLength(0);
    }

    // Create Org A tag, attach to a person, reference in segment -> 409 tag_in_use
    const tagRes = await tagsPost(
      makeRequest(`/api/orgs/${orgASlug}/tags`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          name: `InUse Tag ${randomUUID().slice(0, 6)}`,
          color: "#2E6F5E",
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(tagRes.status).toBe(201);
    const orgATagId = ((await tagRes.json()) as { tag: { id: string } }).tag.id;

    const taggedPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Tina",
      lastName: "Tagged",
    });
    await admin.from("person_tags").insert({
      org_id: orgAId,
      person_id: taggedPersonId,
      tag_id: orgATagId,
    });

    const activeSegRes = await segmentsPost(
      makeRequest(`/api/orgs/${orgASlug}/segments`, {
        method: "POST",
        jar: organizerA.jar,
        json: {
          name: `Active Tag Seg ${randomUUID().slice(0, 6)}`,
          filter_spec: { tag_ids: [orgATagId] },
        },
      }),
      { params: Promise.resolve({ orgSlug: orgASlug }) },
    );
    expect(activeSegRes.status).toBe(201);
    const activeSegId = (
      (await activeSegRes.json()) as { segment: { id: string } }
    ).segment.id;

    const blockedDel = await tagDelete(
      makeRequest(`/api/orgs/${orgASlug}/tags/${orgATagId}`, {
        method: "DELETE",
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, tagId: orgATagId }) },
    );
    expect(blockedDel.status).toBe(409);
    const blockedBody = (await blockedDel.json()) as { code?: string };
    expect(blockedBody.code).toBe("tag_in_use");

    const delSegRes = await segmentDelete(
      makeRequest(`/api/orgs/${orgASlug}/segments/${activeSegId}`, {
        method: "DELETE",
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, segmentId: activeSegId }) },
    );
    expect(delSegRes.status).toBe(200);

    const okDel = await tagDelete(
      makeRequest(`/api/orgs/${orgASlug}/tags/${orgATagId}`, {
        method: "DELETE",
        jar: organizerA.jar,
      }),
      { params: Promise.resolve({ orgSlug: orgASlug, tagId: orgATagId }) },
    );
    expect(okDel.status).toBe(200);
  });
});
