import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { POST as activityPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/activities/route";
import {
  GET as peopleGet,
  POST as peoplePost,
} from "@/app/api/orgs/[orgSlug]/people/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createAuthClient,
  TEST_TOKEN_SECRETS,
  withPgClient,
} from "../../db/helpers";
import {
  CookieJar,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

function mockTurnstileSuccess() {
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.includes("challenges.cloudflare.com/turnstile/v0/siteverify")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(input, init);
    },
  ) as typeof fetch;
}

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C1 Stage C1-5: Final Acceptance & Regression Assertions", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let kiritimatiOrgId = "";
  let kiritimatiSlug = "";
  let niueOrgId = "";
  let niueSlug = "";
  let kiritimatiPersonId = "";
  let niuePersonId = "";
  let staffJar!: CookieJar;
  let staffUserId = "";
  let eventId = "";
  let shiftId = "";
  let supporterUserId = "";
  let supporterEmail = "";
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
    kiritimatiSlug = `c15-kir-${randomUUID().slice(0, 8)}`;
    niueSlug = `c15-niue-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        {
          name: "C1-5 Kiritimati Org",
          slug: kiritimatiSlug,
          timezone: "Pacific/Kiritimati",
          status: "active",
        },
        {
          name: "C1-5 Niue Org",
          slug: niueSlug,
          timezone: "Pacific/Niue",
          status: "active",
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    kiritimatiOrgId = orgs.find((o) => o.slug === kiritimatiSlug)!.id;
    niueOrgId = orgs.find((o) => o.slug === niueSlug)!.id;
    createdOrgIds.push(kiritimatiOrgId, niueOrgId);

    const staff = await createUser("c15-staff");
    staffUserId = staff.id;
    const supp = await createUser("c15-supp");
    supporterUserId = supp.id;
    supporterEmail = supp.email;

    const { error: mErr } = await admin.from("memberships").insert([
      {
        org_id: kiritimatiOrgId,
        user_id: staffUserId,
        role: "organizer",
        can_call_time: false,
      },
      {
        org_id: niueOrgId,
        user_id: staffUserId,
        role: "organizer",
        can_call_time: false,
      },
    ]);
    if (mErr) throw mErr;

    [staffJar, supporterJar] = await Promise.all([
      signInUserViaMagicLink(staff.email),
      signInUserViaMagicLink(supp.email),
    ]);

    kiritimatiPersonId = randomUUID();
    niuePersonId = randomUUID();
    supporterPersonId = randomUUID();

    const { error: pErr } = await admin.from("people").insert([
      {
        id: kiritimatiPersonId,
        org_id: kiritimatiOrgId,
        first_name: "Kiri",
        last_name: "Member",
        email: `kiri-${randomUUID().slice(0, 6)}@example.com`,
        notes: "",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(kiritimatiPersonId),
      },
      {
        id: niuePersonId,
        org_id: niueOrgId,
        first_name: "Niue",
        last_name: "Member",
        email: `niue-${randomUUID().slice(0, 6)}@example.com`,
        notes: "",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(niuePersonId),
      },
      {
        id: supporterPersonId,
        org_id: kiritimatiOrgId,
        first_name: "Taylor",
        last_name: "Supporter",
        email: supporterEmail,
        notes: "ACCEPTANCE_SECRET_PERSON_NOTE",
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(supporterPersonId),
      },
    ]);
    if (pErr) throw pErr;

    await admin.rpc("link_verified_person_accounts", {
      p_user_id: supporterUserId,
      p_verified_email: supporterEmail,
    });

    const today = formatOrgLocalDate(new Date(), "Pacific/Kiritimati");
    await admin.from("supporter_activities").insert([
      {
        org_id: kiritimatiOrgId,
        person_id: supporterPersonId,
        activity_type: "custom",
        status: "completed",
        occurred_on: today,
        title: "ACCEPTANCE_SECRET_STAFF_ACT",
        notes: "Hidden",
        amount_cents: null,
        visibility: "staff_only",
        created_by: staffUserId,
      },
      {
        org_id: kiritimatiOrgId,
        person_id: supporterPersonId,
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: today,
        title: "Visible Yard Sign",
        notes: "ACCEPTANCE_SECRET_ACT_NOTE",
        amount_cents: null,
        visibility: "supporter_visible",
        created_by: staffUserId,
      },
    ]);

    const { data: ev, error: evErr } = await admin
      .from("events")
      .insert({
        org_id: kiritimatiOrgId,
        title: "C1-5 Public Canvass",
        description: "Zero-friction RSVP test",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Civic Center Way",
        address_public: true,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    if (evErr || !ev) throw evErr;
    eventId = ev.id;

    const { data: sh, error: shErr } = await admin
      .from("shifts")
      .insert({
        org_id: kiritimatiOrgId,
        event_id: eventId,
        starts_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 2 * 86400_000 + 7200_000).toISOString(),
        capacity: 20,
      })
      .select("id")
      .single();
    if (shErr || !sh) throw shErr;
    shiftId = sh.id;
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

  it("keeps public_orgs, public_events, and public_shifts unchanged with security_invoker=false, security_barrier=true and zero Batch C1 columns", async () => {
    await withPgClient(async (pg) => {
      const viewsRes = await pg.query<{
        relname: string;
        reloptions: string[] | null;
      }>(
        `SELECT c.relname, c.reloptions
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('public_orgs', 'public_events', 'public_shifts')
         ORDER BY c.relname`,
      );

      expect(viewsRes.rows.map((r) => r.relname)).toEqual([
        "public_events",
        "public_orgs",
        "public_shifts",
      ]);

      for (const row of viewsRes.rows) {
        expect(row.reloptions).toContain("security_invoker=false");
        expect(row.reloptions).toContain("security_barrier=true");
      }

      const colsRes = await pg.query<{
        table_name: string;
        column_name: string;
      }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name IN ('public_orgs', 'public_events', 'public_shifts')
         ORDER BY table_name, ordinal_position`,
      );

      const colsByView: Record<string, string[]> = {};
      for (const r of colsRes.rows) {
        (colsByView[r.table_name] ??= []).push(r.column_name);
      }

      expect(colsByView.public_orgs).toEqual([
        "id",
        "name",
        "slug",
        "logo_url",
        "brand_color",
        "timezone",
        "external_donate_url",
      ]);
      expect(colsByView.public_events).toEqual([
        "id",
        "org_id",
        "title",
        "description",
        "event_type",
        "location_type",
        "address_text",
        "address_public",
        "host_name",
        "created_at",
        "series_id",
        "occurrence_index",
        "hero_image_url",
        "accessibility_flags",
        "accessibility_note",
        "event_tags",
        "geo_lat",
        "geo_lng",
      ]);
      expect(colsByView.public_shifts).toEqual([
        "id",
        "event_id",
        "org_id",
        "starts_at",
        "ends_at",
        "capacity",
        "status",
        "taken_spots",
        "waitlist_enabled",
        "has_waitlist",
      ]);
    });
  });

  it("preserves zero-friction public RSVP with zero auth.users or person_accounts rows created", async () => {
    mockTurnstileSuccess();
    const anonEmail = `anon-rsvp-${randomUUID().slice(0, 8)}@example.com`;
    const ip = `10.${Number.parseInt(randomUUID().slice(0, 2), 16)}.${Number.parseInt(randomUUID().slice(0, 2), 16)}.77`;

    const res = await rsvpPost(
      makeRequest(`/api/public/${kiritimatiSlug}/events/${eventId}/rsvp`, {
        method: "POST",
        headers: { "x-forwarded-for": ip },
        json: {
          first_name: "Zero",
          last_name: "Friction",
          email: anonEmail,
          phone: "+15554443333",
          shift_ids: [shiftId],
          turnstile_token: "ok",
        },
      }),
      { params: Promise.resolve({ orgSlug: kiritimatiSlug, eventId }) },
    );

    expect(res.status).toBe(201);

    const { data: person } = await admin
      .from("people")
      .select("id")
      .eq("org_id", kiritimatiOrgId)
      .eq("email", anonEmail)
      .single();
    expect(person?.id).toBeTruthy();

    const { data: authLookup } = await admin.rpc("find_auth_user_id_by_email", {
      p_email: anonEmail,
    });
    expect(authLookup).toBeNull();

    const { data: paRows } = await admin
      .from("person_accounts")
      .select("id")
      .eq("person_id", person!.id);
    expect(paRows).toEqual([]);
  });

  it("returns [201, 409] on concurrent duplicate email creation via POST /api/orgs/[orgSlug]/people", async () => {
    const raceEmail = `race-${randomUUID().slice(0, 8)}@example.com`;

    const [res1, res2] = await Promise.all([
      peoplePost(
        makeRequest(`/api/orgs/${kiritimatiSlug}/people`, {
          method: "POST",
          jar: staffJar,
          json: {
            first_name: "Race",
            last_name: "One",
            email: raceEmail.toUpperCase(),
          },
        }),
        { params: Promise.resolve({ orgSlug: kiritimatiSlug }) },
      ),
      peoplePost(
        makeRequest(`/api/orgs/${kiritimatiSlug}/people`, {
          method: "POST",
          jar: staffJar,
          json: {
            first_name: "Race",
            last_name: "Two",
            email: raceEmail.toLowerCase(),
          },
        }),
        { params: Promise.resolve({ orgSlug: kiritimatiSlug }) },
      ),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const conflictRes = res1.status === 409 ? res1 : res2;
    const conflictBody = (await conflictRes.json()) as { code?: string };
    expect(conflictBody.code).toBe("duplicate_email");

    const { count } = await admin
      .from("people")
      .select("id", { count: "exact", head: true })
      .eq("org_id", kiritimatiOrgId)
      .eq("email", raceEmail.toLowerCase());
    expect(count).toBe(1);
  });

  it("enforces org-local timezone boundaries for completed activity dates (Pacific/Kiritimati vs Pacific/Niue)", async () => {
    const kiritimatiToday = formatOrgLocalDate(
      new Date(),
      "Pacific/Kiritimati",
    );
    const niueToday = formatOrgLocalDate(new Date(), "Pacific/Niue");
    expect(kiritimatiToday > niueToday).toBe(true);

    const kirOk = await activityPost(
      makeRequest(
        `/api/orgs/${kiritimatiSlug}/people/${kiritimatiPersonId}/activities`,
        {
          method: "POST",
          jar: staffJar,
          json: {
            activity_type: "yard_sign",
            status: "completed",
            occurred_on: kiritimatiToday,
            title: "Today in Kiritimati",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: kiritimatiSlug,
          personId: kiritimatiPersonId,
        }),
      },
    );
    expect(kirOk.status).toBe(201);

    const niueFutureRejected = await activityPost(
      makeRequest(`/api/orgs/${niueSlug}/people/${niuePersonId}/activities`, {
        method: "POST",
        jar: staffJar,
        json: {
          activity_type: "yard_sign",
          status: "completed",
          occurred_on: kiritimatiToday,
          title: "Tomorrow in Niue",
        },
      }),
      {
        params: Promise.resolve({
          orgSlug: niueSlug,
          personId: niuePersonId,
        }),
      },
    );
    expect(niueFutureRejected.status).toBe(422);

    const niuePlannedOk = await activityPost(
      makeRequest(`/api/orgs/${niueSlug}/people/${niuePersonId}/activities`, {
        method: "POST",
        jar: staffJar,
        json: {
          activity_type: "yard_sign",
          status: "planned",
          occurred_on: kiritimatiToday,
          title: "Planned tomorrow in Niue",
        },
      }),
      {
        params: Promise.resolve({
          orgSlug: niueSlug,
          personId: niuePersonId,
        }),
      },
    );
    expect(niuePlannedOk.status).toBe(201);
  });

  it("guarantees /me projection safety and zero PostgREST/API leakage for supporters", async () => {
    const meRes = await meGet(
      makeRequest(`/api/orgs/${kiritimatiSlug}/me`, { jar: supporterJar }),
      { params: Promise.resolve({ orgSlug: kiritimatiSlug }) },
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("cache-control")).toBe("no-store");
    const rawJson = await meRes.text();
    expect(rawJson).not.toContain("ACCEPTANCE_SECRET_PERSON_NOTE");
    expect(rawJson).not.toContain("ACCEPTANCE_SECRET_STAFF_ACT");
    expect(rawJson).not.toContain("ACCEPTANCE_SECRET_ACT_NOTE");
    expect(rawJson).not.toContain("unsubscribe_token_hash");
    expect(rawJson).not.toContain('"notes"');

    const parsed = JSON.parse(rawJson) as {
      linked: boolean;
      activities: Array<{ title: string }>;
    };
    expect(parsed.linked).toBe(true);
    expect(parsed.activities.map((a) => a.title)).toEqual([
      "Visible Yard Sign",
    ]);

    const dirDenied = await peopleGet(
      makeRequest(`/api/orgs/${kiritimatiSlug}/people`, { jar: supporterJar }),
      { params: Promise.resolve({ orgSlug: kiritimatiSlug }) },
    );
    expect(dirDenied.status).toBe(403);

    const postDenied = await peoplePost(
      makeRequest(`/api/orgs/${kiritimatiSlug}/people`, {
        method: "POST",
        jar: supporterJar,
        json: { first_name: "No", last_name: "Way", email: "nw@example.com" },
      }),
      { params: Promise.resolve({ orgSlug: kiritimatiSlug }) },
    );
    expect(postDenied.status).toBe(403);

    // Direct PostgREST isolation check for supporter JWT
    const suppClient = createAuthClient({
      userId: supporterUserId,
      aal: "aal2",
      email: supporterEmail,
    });
    const peopleDirect = await suppClient
      .from("people")
      .select("*")
      .eq("org_id", kiritimatiOrgId);
    expect(peopleDirect.data).toEqual([]);

    const actDirect = await suppClient
      .from("supporter_activities")
      .select("*")
      .eq("org_id", kiritimatiOrgId);
    expect(actDirect.data).toEqual([]);

    const paDirect = await suppClient.from("person_accounts").select("*");
    expect(paDirect.error).not.toBeNull();
  });
});
