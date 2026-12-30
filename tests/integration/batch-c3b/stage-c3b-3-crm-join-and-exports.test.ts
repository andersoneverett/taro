import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as rosterCsvGet } from "@/app/api/orgs/[orgSlug]/events/[eventId]/roster.csv/route";
import { GET as peopleCsvGet } from "@/app/api/orgs/[orgSlug]/exports/people.csv/route";
import { POST as meReferralPost } from "@/app/api/orgs/[orgSlug]/me/referral-code/route";
import { GET as meGet } from "@/app/api/orgs/[orgSlug]/me/route";
import { POST as bulkPost } from "@/app/api/orgs/[orgSlug]/people/bulk/route";
import { GET as followUpsGet } from "@/app/api/orgs/[orgSlug]/people/follow-ups/route";
import { POST as importPost } from "@/app/api/orgs/[orgSlug]/people/import/route";
import { GET as personDetailGet } from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { POST as touchPost } from "@/app/api/orgs/[orgSlug]/people/[personId]/touch/route";
import { GET as peopleListGet } from "@/app/api/orgs/[orgSlug]/people/route";
import { POST as seedStartersPost } from "@/app/api/orgs/[orgSlug]/segments/seed-starters/route";
import { POST as joinPost } from "@/app/api/public/[orgSlug]/join/route";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { makePersonInsert, uniqueSlug } from "../../db/helpers";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockResendAndTurnstile(sentEmails: Array<Record<string, unknown>>) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("challenges.cloudflare.com")) {
      return new Response(
        JSON.stringify({
          success: true,
          hostname: "localhost",
          action: "join",
        }),
        { status: 200 },
      );
    }
    if (url.includes("api.resend.com")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentEmails.push(body);
      return new Response(JSON.stringify({ id: `msg_${randomUUID().slice(0, 8)}` }), {
        status: 200,
      });
    }
    return originalFetch(input, init);
  });
}

describe("Stage C3b-3 APIs: CRM beef-up, evergreen /join, Share Kit, and CSV exports / Action Network bridge", () => {
  it("covers follow-ups redaction, touch logging, bulk 20-tag rollback, starter segments, and engagement_stage filter", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = uniqueSlug("c3b3crm");
    const orgEmail = `c3b3-org-${randomUUID()}@example.com`;
    const platEmail = `c3b3-plat-${randomUUID()}@example.com`;
    const orgUserId = (await admin.auth.admin.createUser({ email: orgEmail, email_confirm: true })).data.user!.id;
    const platUserId = (await admin.auth.admin.createUser({ email: platEmail, email_confirm: true })).data.user!.id;

    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "CRM API Org", slug: orgSlug, timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgUserId, role: "organizer" });
      await admin.from("platform_admins").insert({ user_id: platUserId });

      const p1 = makePersonInsert(orgId, `p1-${randomUUID()}@example.com`);
      const p2 = makePersonInsert(orgId, `p2-${randomUUID()}@example.com`);
      await admin.from("people").insert([p1, p2]);

      const orgJar = await signInUserViaMagicLink(orgEmail);
      const platJar = await signInUserViaMagicLink(platEmail);
      await enrollAndVerifyTotp(platJar);

      // Log touch with next follow-up.
      const touchRes = await touchPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/${p1.id}/touch`, {
          method: "POST",
          jar: orgJar,
          json: {
            title: "Welcome phone call",
            notes: "Very enthusiastic",
            next_follow_up_at: new Date(Date.now() - 3600_000).toISOString(),
            next_follow_up_note: "Private organizer note",
          },
        }),
        { params: Promise.resolve({ orgSlug, personId: p1.id }) },
      );
      expect(touchRes.status).toBe(201);

      // Organizer sees follow-up note; Platform Admin sees null redacted note.
      const orgFu = await followUpsGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/follow-ups?bucket=all&owner=all`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(orgFu.status).toBe(200);
      expect(((await orgFu.json()) as { follow_ups: Array<{ next_follow_up_note: string | null }> }).follow_ups[0]?.next_follow_up_note).toBe("Private organizer note");

      const platFu = await followUpsGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/follow-ups?bucket=all&owner=all`, { jar: platJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(platFu.status).toBe(200);
      expect(((await platFu.json()) as { follow_ups: Array<{ next_follow_up_note: string | null }> }).follow_ups[0]?.next_follow_up_note).toBeNull();

      // Seed starter segments idempotently.
      const seed1 = await seedStartersPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/segments/seed-starters`, { method: "POST", jar: orgJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(seed1.status).toBe(200);
      expect((await seed1.json()).inserted_count).toBe(5);
      const seed2 = await seedStartersPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/segments/seed-starters`, { method: "POST", jar: orgJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect((await seed2.json()).inserted_count).toBe(0);

      // Directory engagement_stage filter works.
      const dirRes = await peopleListGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people?engagement_stage=new`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(dirRes.status).toBe(200);
      expect(((await dirRes.json()) as { people: unknown[] }).people.length).toBeGreaterThanOrEqual(2);

      // Bulk update 20-tag cap rollback all-or-nothing.
      const tags = (await admin.from("supporter_tags").insert(Array.from({ length: 21 }, (_, i) => ({ org_id: orgId, name: `BTag${i}`, slug: `btag-${i}` }))).select("id")).data!.map((t) => t.id);
      const okBulk = await bulkPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/bulk`, {
          method: "POST",
          jar: orgJar,
          json: { person_ids: [p1.id], action: "add_tags", tag_ids: tags.slice(0, 20) },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(okBulk.status).toBe(200);

      const failBulk = await bulkPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/bulk`, {
          method: "POST",
          jar: orgJar,
          json: { person_ids: [p1.id, p2.id], action: "add_tags", tag_ids: [tags[20]!] },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(failBulk.status).toBe(409);
      expect((await admin.from("person_tags").select("tag_id").eq("person_id", p2.id)).data).toEqual([]);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgUserId);
      await admin.auth.admin.deleteUser(platUserId);
    }
  });

  it("covers evergreen /join (honeypot, welcome drain, zero-mutation anti-enum), Share Kit /me, and CSV exports/imports", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockResendAndTurnstile(sentEmails);

    const admin = createSupabaseAdminClient();
    const orgSlug = uniqueSlug("c3b3jx");
    const orgEmail = `c3b3j-org-${randomUUID()}@example.com`;
    const platEmail = `c3b3j-plat-${randomUUID()}@example.com`;
    const supEmail = `c3b3j-sup-${randomUUID()}@example.com`;
    const orgUserId = (await admin.auth.admin.createUser({ email: orgEmail, email_confirm: true })).data.user!.id;
    const platUserId = (await admin.auth.admin.createUser({ email: platEmail, email_confirm: true })).data.user!.id;
    const supUserId = (await admin.auth.admin.createUser({ email: supEmail, email_confirm: true })).data.user!.id;

    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "Join Export Org", slug: orgSlug, timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgUserId, role: "organizer" });
      await admin.from("platform_admins").insert({ user_id: platUserId });

      const referrer = makePersonInsert(orgId, supEmail);
      await admin.from("people").insert({ ...referrer, first_name: "Ref", last_name: "Host" });
      await admin.from("person_accounts").insert({ org_id: orgId, user_id: supUserId, person_id: referrer.id });

      const supJar = await signInUserViaMagicLink(supEmail);
      const orgJar = await signInUserViaMagicLink(orgEmail);
      const platJar = await signInUserViaMagicLink(platEmail);
      await enrollAndVerifyTotp(platJar);

      // Provision supporter referral code via POST /me/referral-code.
      const refRes = await meReferralPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/me/referral-code`, { method: "POST", jar: supJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(refRes.status).toBe(200);
      const refJson = (await refRes.json()) as { referral_code: string; join_url: string };
      expect(refJson.referral_code).toMatch(/^[a-z0-9]{8}$/);
      expect(refJson.join_url).toContain(`/join?ref=${refJson.referral_code}`);

      // Honeypot silently returns 200 without creating a person or email.
      const hpEmail = `hp-${randomUUID()}@example.com`;
      const hpRes = await joinPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Bot",
            last_name: "User",
            email: hpEmail,
            website: "https://spam.example.com",
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(hpRes.status).toBe(200);
      expect((await admin.from("people").select("id").eq("org_id", orgId).eq("email", hpEmail)).data).toEqual([]);

      // Net-new evergreen join with referral code -> drains join_welcome.
      const newEmail = `newj-${randomUUID()}@example.com`;
      const j1 = await joinPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Ada",
            last_name: "Joined",
            email: newEmail,
            email_updates_opt_in: true,
            referral_code: refJson.referral_code,
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(j1.status).toBe(200);
      expect(sentEmails.filter((e) => String(e.subject ?? "").includes("Welcome to Join Export Org"))).toHaveLength(1);

      // Existing email join: identical 200, zero mutation, zero second welcome email.
      const j2 = await joinPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Overwrite",
            last_name: "Attempt",
            email: newEmail,
            email_updates_opt_in: false,
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(j2.status).toBe(200);
      expect(sentEmails.filter((e) => String(e.subject ?? "").includes("Welcome to Join Export Org"))).toHaveLength(1);
      const adaRow = (await admin.from("people").select("id, first_name, referrer_person_id, broadcast_opt_out").eq("org_id", orgId).eq("email", newEmail).single()).data!;
      expect(adaRow.first_name).toBe("Ada");
      expect(adaRow.referrer_person_id).toBe(referrer.id);
      expect(adaRow.broadcast_opt_out).toBe(false);

      // /me returns share_kit with aggregate recruited_count=1 (zero peer PII).
      const meRes = await meGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/me`, { jar: supJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      const meJson = (await meRes.json()) as { share_kit: { referral_code: string; recruited_count: number } };
      expect(meJson.share_kit.referral_code).toBe(refJson.referral_code);
      expect(meJson.share_kit.recruited_count).toBe(1);
      expect(JSON.stringify(meJson.share_kit)).not.toContain(newEmail);

      // Staff detail returns referred_by and recruited_count.
      const detailRes = await personDetailGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/${adaRow.id}`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug, personId: adaRow.id }) },
      );
      const detailJson = (await detailRes.json()) as { referred_by: { id: string } | null; recruited_count: number };
      expect(detailJson.referred_by?.id).toBe(referrer.id);

      const refDetailRes = await personDetailGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/${referrer.id}`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug, personId: referrer.id }) },
      );
      expect(((await refDetailRes.json()) as { recruited_count: number }).recruited_count).toBe(1);

      // Action Network CSV import bridge persists external_id, unsubscribed -> broadcast_opt_out, bounced -> bad_email.
      const bouncedEmail = `bounced-${randomUUID()}@example.com`;
      const unsubEmail = `unsub-${randomUUID()}@example.com`;
      const dncPerson = makePersonInsert(orgId, `dnc-${randomUUID()}@example.com`);
      await admin.from("people").insert({ ...dncPerson, do_not_contact: true, do_not_contact_at: new Date().toISOString() });
      const impRes = await importPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/people/import`, {
          method: "POST",
          jar: orgJar,
          json: {
            filename: "an-export.csv",
            idempotency_key: `an-${randomUUID()}`,
            conflict_mode: "merge_fill_blanks",
            csv_text: `first_name,last_name,email,can2_user_id,email_status\nBounced,Person,${bouncedEmail},an-b1,bounced\nUnsub,Person,${unsubEmail},an-u1,unsubscribed\nFormula,=CMD(),formula-${randomUUID()}@example.com,an-f1,subscribed\n`,
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(impRes.status).toBe(200);
      expect((await admin.from("people").select("bad_email").eq("org_id", orgId).eq("email", bouncedEmail).single()).data?.bad_email).toBe(true);
      expect((await admin.from("people").select("broadcast_opt_out").eq("org_id", orgId).eq("email", unsubEmail).single()).data?.broadcast_opt_out).toBe(true);

      // Platform Admin is flat-denied 403 on people.csv and roster.csv exports.
      const eventId = (await admin.from("events").insert({ org_id: orgId, title: "Export Event", event_type: "canvass", location_type: "in_person", visibility: "public", status: "published" }).select("id").single()).data!.id;
      const shiftId = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: new Date(Date.now() + 86_400_000).toISOString(), ends_at: new Date(Date.now() + 90_000_000).toISOString(), capacity: 1, waitlist_enabled: true }).select("id").single()).data!.id;
      await admin.from("rsvps").insert({ org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: referrer.id, status: "confirmed" });
      await admin.from("shift_waitlist_entries").insert({ org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: adaRow.id, status: "waiting" });

      expect((await peopleCsvGet(makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/exports/people.csv`, { jar: platJar }), { params: Promise.resolve({ orgSlug }) })).status).toBe(403);
      expect((await rosterCsvGet(makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/roster.csv`, { jar: platJar }), { params: Promise.resolve({ orgSlug, eventId }) })).status).toBe(403);

      // Organizer Action Network CSV export excludes DNC, maps bounced & unsubscribed, neutralizes formula.
      const anCsvRes = await peopleCsvGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/exports/people.csv?format=action_network`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(anCsvRes.status).toBe(200);
      expect(anCsvRes.headers.get("Cache-Control")).toBe("no-store");
      const anText = await anCsvRes.text();
      expect(anText).not.toContain(dncPerson.email);
      expect(anText).toContain(`${bouncedEmail},,,bounced`);
      expect(anText).toContain(`${unsubEmail},,,unsubscribed`);
      expect(anText).toContain("'=CMD()");

      // Organizer event roster.csv includes both RSVP and waitlist rows.
      const rosterCsvRes = await rosterCsvGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/roster.csv`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(rosterCsvRes.status).toBe(200);
      const rosterText = await rosterCsvRes.text();
      expect(rosterText).toContain("rsvp,Export Event");
      expect(rosterText).toContain("waitlist,Export Event");

      // PII-free people.exported audit log recorded.
      const { data: auditRows } = await admin.from("audit_log").select("action, metadata").eq("org_id", orgId).eq("action", "people.exported");
      expect(auditRows?.length).toBeGreaterThanOrEqual(1);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgUserId);
      await admin.auth.admin.deleteUser(platUserId);
      await admin.auth.admin.deleteUser(supUserId);
    }
  });
});
