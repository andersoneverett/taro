import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as hostWalkInPost } from "@/app/api/host/[token]/walk-in/route";
import { POST as hostCheckInPost } from "@/app/api/host/[token]/check-in/route";
import { GET as hostRosterGet } from "@/app/api/host/[token]/route";
import {
  DELETE as manageDelete,
  PATCH as managePatch,
} from "@/app/api/manage/[token]/route";
import { POST as seriesCancelPost } from "@/app/api/orgs/[orgSlug]/event-series/[seriesId]/cancel/route";
import { PATCH as seriesPatch } from "@/app/api/orgs/[orgSlug]/event-series/[seriesId]/route";
import { POST as seriesCreatePost } from "@/app/api/orgs/[orgSlug]/event-series/route";
import { DELETE as hostDelete } from "@/app/api/orgs/[orgSlug]/events/[eventId]/hosts/[hostId]/route";
import {
  GET as hostsGet,
  POST as hostsPost,
} from "@/app/api/orgs/[orgSlug]/events/[eventId]/hosts/route";
import { PATCH as shiftPatch } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  makePersonInsert,
  TEST_TOKEN_SECRETS,
  uniqueSlug,
} from "../../db/helpers";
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
      return new Response(JSON.stringify({ success: true }), { status: 200 });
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

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

function futureLocalDate(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString().slice(0, 10);
}

describe("Stage C3b-2 APIs: recurring series, shift waitlists, and volunteer host flow", () => {
  it("handles recurring event series POST/PATCH/cancel, detach skip, and waitlist promotion drain", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockResendAndTurnstile(sentEmails);

    const admin = createSupabaseAdminClient();
    const orgSlug = uniqueSlug("c3b2s");
    const adminEmail = `c3b2-adm-${randomUUID()}@example.com`;
    const adminUserId = (
      await admin.auth.admin.createUser({ email: adminEmail, email_confirm: true })
    ).data.user!.id;

    let orgId = "";
    try {
      orgId = (
        await admin
          .from("orgs")
          .insert({ name: "Series API Org", slug: orgSlug, timezone: "America/New_York", status: "active" })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: adminUserId, role: "admin" });

      const adminJar = await signInUserViaMagicLink(adminEmail);
      await enrollAndVerifyTotp(adminJar);

      // Invalid spring-forward DST time rejected cleanly.
      const dstRes = await seriesCreatePost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series`, {
          method: "POST",
          jar: adminJar,
          json: {
            title: "Bad DST Series",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            recurrence_rule: "weekly",
            occurrence_count: 2,
            anchor_local_date: "2027-03-14",
            local_start_time: "02:30",
            duration_minutes: 60,
            timezone: "America/New_York",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(dstRes.status).toBe(400);
      expect((await dstRes.json()).code).toBe("invalid_dst_time");

      // Create valid series & replay idempotently.
      const reqId = `series-${randomUUID()}`;
      const createBody = {
        client_request_id: reqId,
        title: "Weekly Knock",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "200 Oak Ave",
        recurrence_rule: "weekly",
        occurrence_count: 2,
        anchor_local_date: futureLocalDate(10),
        local_start_time: "10:00",
        duration_minutes: 120,
        timezone: "America/New_York",
        shift_template: [{ offset_minutes: 0, duration_minutes: 120, capacity: 1, waitlist_enabled: true }],
      };
      const createRes = await seriesCreatePost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series`, {
          method: "POST",
          jar: adminJar,
          json: createBody,
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { series_id: string; replayed: boolean; event_ids: string[] };
      expect(created.replayed).toBe(false);
      expect(created.event_ids).toHaveLength(2);

      const replayRes = await seriesCreatePost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series`, {
          method: "POST",
          jar: adminJar,
          json: createBody,
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(replayRes.status).toBe(200);
      expect((await replayRes.json()).replayed).toBe(true);

      // Put 1 confirmed + 1 waiting on occurrence #1, then increase capacity via PATCH shift.
      const ev1 = created.event_ids[0]!;
      const shift1 = (await admin.from("shifts").select("id").eq("event_id", ev1).single()).data!.id;
      const p1 = makePersonInsert(orgId, `s1-${randomUUID()}@example.com`);
      const p2 = makePersonInsert(orgId, `s2-${randomUUID()}@example.com`);
      await admin.from("people").insert([p1, p2]);
      await admin.from("rsvps").insert({ org_id: orgId, event_id: ev1, shift_id: shift1, person_id: p1.id, status: "confirmed" });
      await admin.from("shift_waitlist_entries").insert({ org_id: orgId, event_id: ev1, shift_id: shift1, person_id: p2.id, status: "waiting" });

      // Lowering capacity below active RSVPs (impossible here since 1 active, so test shift capacity=2 promotes waiter).
      const patchShiftRes = await shiftPatch(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${ev1}/shifts/${shift1}`, {
          method: "PATCH",
          jar: adminJar,
          json: { capacity: 2 },
        }),
        { params: Promise.resolve({ orgSlug, eventId: ev1, shiftId: shift1 }) },
      );
      expect(patchShiftRes.status).toBe(200);
      const patched = (await patchShiftRes.json()) as { promoted_count: number };
      expect(patched.promoted_count).toBe(1);

      // Confirm waitlist_promoted email drained with .ics attachment.
      const promotedEmail = sentEmails.find((e) => String(e.subject ?? "").includes("Spot opened"));
      expect(promotedEmail).toBeTruthy();
      expect(Array.isArray(promotedEmail?.attachments)).toBe(true);
      expect((promotedEmail?.attachments as unknown[]).length).toBeGreaterThanOrEqual(1);

      // Capacity below active (2) returns 409.
      const shrinkRes = await shiftPatch(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${ev1}/shifts/${shift1}`, {
          method: "PATCH",
          jar: adminJar,
          json: { capacity: 1 },
        }),
        { params: Promise.resolve({ orgSlug, eventId: ev1, shiftId: shift1 }) },
      );
      expect(shrinkRes.status).toBe(409);
      expect((await shrinkRes.json()).code).toBe("capacity_below_active_rsvps");

      // Series PATCH skips detached ev1 and updates only ev2.
      const patchSeriesRes = await seriesPatch(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series/${created.series_id}`, {
          method: "PATCH",
          jar: adminJar,
          json: { title: "Updated Weekly Knock" },
        }),
        { params: Promise.resolve({ orgSlug, seriesId: created.series_id }) },
      );
      expect(patchSeriesRes.status).toBe(200);
      expect((await patchSeriesRes.json()).updated_events).toBe(1);

      // Cancel series cleanly.
      const cancelRes = await seriesCancelPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/event-series/${created.series_id}/cancel`, {
          method: "POST",
          jar: adminJar,
          json: { include_detached: true },
        }),
        { params: Promise.resolve({ orgSlug, seriesId: created.series_id }) },
      );
      expect(cancelRes.status).toBe(200);
      expect((await cancelRes.json()).series_status).toBe("cancelled");
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(adminUserId);
    }
  });

  it("handles public waitlist join (anti-enumeration, no duplicate drain), anti-line-jumping, and manage cancel/patch promotion", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockResendAndTurnstile(sentEmails);

    const admin = createSupabaseAdminClient();
    const orgSlug = uniqueSlug("c3b2w");
    let orgId = "";
    try {
      orgId = (
        await admin
          .from("orgs")
          .insert({ name: "Waitlist API Org", slug: orgSlug, timezone: "America/New_York", status: "active" })
          .select("id")
          .single()
      ).data!.id;
      const eventId = (
        await admin
          .from("events")
          .insert({ org_id: orgId, title: "Phonebank", event_type: "phonebank", location_type: "virtual", visibility: "public", status: "published" })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("event_private_details").insert({ event_id: eventId, org_id: orgId, join_url: "https://meet.example.org/pb" });
      const shiftId = (
        await admin
          .from("shifts")
          .insert({ org_id: orgId, event_id: eventId, starts_at: futureIso(48), ends_at: futureIso(50), capacity: 1, waitlist_enabled: true })
          .select("id")
          .single()
      ).data!.id;

      // First RSVP fills capacity=1.
      const holderEmail = `holder-${randomUUID()}@example.com`;
      const rsvp1 = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Seat",
            last_name: "One",
            email: holderEmail,
            shift_ids: [shiftId],
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(rsvp1.status).toBe(201);

      // Join waitlist (first time drains waitlist_joined without .ics).
      const waiterEmail = `waiter-${randomUUID()}@example.com`;
      const wl1 = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Wait",
            last_name: "Two",
            email: waiterEmail,
            shift_ids: [shiftId],
            join_waitlist: true,
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(wl1.status).toBe(201);
      const wlEmailsBefore = sentEmails.filter((e) => String(e.subject ?? "").includes("Waitlist confirmed"));
      expect(wlEmailsBefore).toHaveLength(1);
      expect(wlEmailsBefore[0]?.attachments).toBeUndefined();

      // Re-joining waitlist returns identical 201 and does NOT send a second email.
      const wl2 = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Wait",
            last_name: "Two",
            email: waiterEmail,
            shift_ids: [shiftId],
            join_waitlist: true,
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(wl2.status).toBe(201);
      expect(sentEmails.filter((e) => String(e.subject ?? "").includes("Waitlist confirmed"))).toHaveLength(1);

      // Anti-line-jumping: if capacity increases outside promotion, direct RSVP gets 409 shift_waitlist_active.
      await admin.from("shifts").update({ capacity: 2 }).eq("id", shiftId);
      const jumpRes = await rsvpPost(
        new NextRequest(`http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: "Jump",
            last_name: "Line",
            email: `jump-${randomUUID()}@example.com`,
            shift_ids: [shiftId],
            turnstile_token: "ok",
          }),
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(jumpRes.status).toBe(409);
      expect((await jumpRes.json()).code).toBe("shift_waitlist_active");

      // Restore capacity=1 and cancel holder via /api/manage/[token] DELETE -> promotes waiter + drains waitlist_promoted.
      await admin.from("shifts").update({ capacity: 1 }).eq("id", shiftId);
      const holderPerson = (await admin.from("people").select("id").eq("org_id", orgId).eq("email", holderEmail).single()).data!;
      const manageTokRow = (await admin.from("event_manage_tokens").select("id, key_version").eq("org_id", orgId).eq("person_id", holderPerson.id).single()).data!;
      const rawManageToken = deriveVersionedToken({
        purpose: "manage",
        keyVersion: manageTokRow.key_version,
        rowId: manageTokRow.id,
        secrets: TEST_TOKEN_SECRETS,
      }).rawToken;

      const delRes = await manageDelete(
        new NextRequest(`http://localhost:3000/api/manage/${rawManageToken}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shift_id: shiftId }),
        }),
        { params: Promise.resolve({ token: rawManageToken }) },
      );
      expect(delRes.status).toBe(200);
      expect(sentEmails.some((e) => String(e.subject ?? "").includes("Spot opened"))).toBe(true);

      // Verify managePatch is wired and accepts calls cleanly (switching into same shift).
      const patchRes = await managePatch(
        new NextRequest(`http://localhost:3000/api/manage/${rawManageToken}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_shift_ids: [shiftId] }),
        }),
        { params: Promise.resolve({ token: rawManageToken }) },
      );
      expect([200, 409]).toContain(patchRes.status);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
    }
  });

  it("enforces host management RBAC, raw-token-once, key_version gate, no-referrer/no-store headers, check-in, walk-in replay, and revocation", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = uniqueSlug("c3b2h");
    const orgEmail = `c3b2-h-org-${randomUUID()}@example.com`;
    const platEmail = `c3b2-h-plat-${randomUUID()}@example.com`;
    const orgUserId = (await admin.auth.admin.createUser({ email: orgEmail, email_confirm: true })).data.user!.id;
    const platUserId = (await admin.auth.admin.createUser({ email: platEmail, email_confirm: true })).data.user!.id;

    let orgId = "";
    try {
      orgId = (
        await admin
          .from("orgs")
          .insert({ name: "Host API Org", slug: orgSlug, timezone: "America/New_York", status: "active" })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgUserId, role: "organizer" });
      await admin.from("platform_admins").insert({ user_id: platUserId });

      const eventId = (
        await admin
          .from("events")
          .insert({ org_id: orgId, title: "Neighborhood Walk", event_type: "canvass", location_type: "in_person", address_text: "1 Park Way", visibility: "public", status: "published" })
          .select("id")
          .single()
      ).data!.id;
      const shiftId = (
        await admin
          .from("shifts")
          .insert({ org_id: orgId, event_id: eventId, starts_at: futureIso(2), ends_at: futureIso(4), capacity: 10 })
          .select("id")
          .single()
      ).data!.id;

      const hostPerson = makePersonInsert(orgId, `host-${randomUUID()}@example.com`);
      const volPerson = makePersonInsert(orgId, `vol-${randomUUID()}@example.com`);
      await admin.from("people").insert([
        { ...hostPerson, first_name: "Host", last_name: "Lead" },
        { ...volPerson, first_name: "Val", last_name: "Volunteer" },
      ]);
      const rsvpId = (
        await admin
          .from("rsvps")
          .insert({ org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: volPerson.id, status: "confirmed" })
          .select("id")
          .single()
      ).data!.id;

      const orgJar = await signInUserViaMagicLink(orgEmail);
      const platJar = await signInUserViaMagicLink(platEmail);
      await enrollAndVerifyTotp(platJar);

      // Platform Admin is read-only: GET allowed, POST denied 403.
      const platList = await hostsGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/hosts`, { jar: platJar }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(platList.status).toBe(200);
      const platPost = await hostsPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/hosts`, {
          method: "POST",
          jar: platJar,
          json: { person_id: hostPerson.id },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(platPost.status).toBe(403);

      // Organizer creates host link; raw token returned once, never token_hash.
      const createRes = await hostsPost(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/hosts`, {
          method: "POST",
          jar: orgJar,
          json: { person_id: hostPerson.id },
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { host: { id: string; token_hash?: string }; token: string; host_url: string };
      expect(created.token.length).toBeGreaterThan(20);
      expect(created.host.token_hash).toBeUndefined();
      expect(created.host_url).toContain(`/h/${created.token}`);

      // GET list never exposes token_hash.
      const listRes = await hostsGet(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/hosts`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      const listJson = (await listRes.json()) as { hosts: Array<Record<string, unknown>> };
      expect(listJson.hosts).toHaveLength(1);
      expect(listJson.hosts[0]).not.toHaveProperty("token_hash");

      // Public host GET roster returns minimal projection + strict headers.
      const rosterRes = await hostRosterGet(
        new NextRequest(`http://localhost:3000/api/host/${created.token}`),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(rosterRes.status).toBe(200);
      expect(rosterRes.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(rosterRes.headers.get("Cache-Control")).toBe("no-store");
      const rosterBody = (await rosterRes.json()) as { roster: Array<Record<string, unknown>> };
      expect(rosterBody.roster).toHaveLength(1);
      expect(rosterBody.roster[0]).not.toHaveProperty("email");
      expect(rosterBody.roster[0]).not.toHaveProperty("phone");

      // Host check-in marks volunteer attended.
      const checkInRes = await hostCheckInPost(
        new NextRequest(`http://localhost:3000/api/host/${created.token}/check-in`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rsvp_id: rsvpId, status: "attended" }),
        }),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(checkInRes.status).toBe(200);
      expect((await checkInRes.json()).status).toBe("attended");

      // Host walk-in creates + idempotently replays.
      const walkKey = `walkin-${randomUUID()}`;
      const walkBody = {
        shift_id: shiftId,
        idempotency_key: walkKey,
        first_name: "New",
        last_name: "Walkin",
        email: `walkin-${randomUUID()}@example.com`,
      };
      const w1 = await hostWalkInPost(
        new NextRequest(`http://localhost:3000/api/host/${created.token}/walk-in`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(walkBody),
        }),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(w1.status).toBe(201);
      const w2 = await hostWalkInPost(
        new NextRequest(`http://localhost:3000/api/host/${created.token}/walk-in`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(walkBody),
        }),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(w2.status).toBe(200);
      expect((await w2.json()).walkin_count).toBe(1);

      // Rotated-out key_version rejected generically with 403 before RPC.
      await admin.from("event_hosts").update({ key_version: 0 }).eq("id", created.host.id);
      const rotatedRes = await hostRosterGet(
        new NextRequest(`http://localhost:3000/api/host/${created.token}`),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(rotatedRes.status).toBe(403);
      const rotatedJson = (await rotatedRes.json()) as { code: string; event_title?: string };
      expect(rotatedJson.code).toBe("host_token_revoked");
      expect(rotatedJson.event_title).toBeUndefined();

      // Restore key_version and revoke via DELETE.
      await admin.from("event_hosts").update({ key_version: 1 }).eq("id", created.host.id);
      const revRes = await hostDelete(
        makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/events/${eventId}/hosts/${created.host.id}`, {
          method: "DELETE",
          jar: orgJar,
        }),
        { params: Promise.resolve({ orgSlug, eventId, hostId: created.host.id }) },
      );
      expect(revRes.status).toBe(200);

      const postRevoke = await hostRosterGet(
        new NextRequest(`http://localhost:3000/api/host/${created.token}`),
        { params: Promise.resolve({ token: created.token }) },
      );
      expect(postRevoke.status).toBe(403);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgUserId);
      await admin.auth.admin.deleteUser(platUserId);
    }
  });
});
