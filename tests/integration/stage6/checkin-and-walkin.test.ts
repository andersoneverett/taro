import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PATCH as rsvpPatch } from "@/app/api/orgs/[orgSlug]/events/[eventId]/rsvps/[rsvpId]/route";
import { POST as bulkNoShowPost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/bulk-no-show/route";
import { POST as walkInPost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/walk-in/route";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { makeRequest, signInUserViaMagicLink } from "../stage2/helpers";

const TEST_SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 6 check-in, bulk no-show & record_walk_in RPC", () => {
  it("blocks anon from invoking record_walk_in RPC directly", async () => {
    const anon = createSupabaseEphemeralAnonClient();
    const { error } = await anon.rpc("record_walk_in", {
      p_org_id: randomUUID(),
      p_event_id: randomUUID(),
      p_shift_id: randomUUID(),
      p_person_id: randomUUID(),
      p_unsub_hash: "a".repeat(64),
      p_unsub_key_ver: 1,
      p_person_input: {
        first_name: "Blocked",
        last_name: "Anon",
        email: "blocked@example.com",
      },
    });
    expect(error).not.toBeNull();
  });

  it("handles capacity bypass, updating existing confirmed/no_show RSVP without duplicating, safe people upsert, cancelled shift & suspended org rejection, attendance updates, and bulk no-show", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s6walk");
    const organizerEmail = `s6-org-${randomUUID()}@example.com`;
    const organizerUserId = (
      await admin.auth.admin.createUser({
        email: organizerEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 6 Check-In Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin
      .from("memberships")
      .insert({ org_id: orgId, user_id: organizerUserId, role: "organizer" });

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Check-In Canvass",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const start = new Date(Date.now() + 2 * 3600_000).toISOString();
      const end = new Date(Date.now() + 4 * 3600_000).toISOString();

      const activeShiftId = (
        await admin
          .from("shifts")
          .insert({
            event_id: eventId,
            org_id: orgId,
            starts_at: start,
            ends_at: end,
            capacity: 1,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const cancelledShiftId = (
        await admin
          .from("shifts")
          .insert({
            event_id: eventId,
            org_id: orgId,
            starts_at: start,
            ends_at: end,
            capacity: 10,
            status: "cancelled",
          })
          .select("id")
          .single()
      ).data!.id;

      // Seed 3 people: existing confirmed (fills capacity=1), second confirmed, and cancelled RSVP.
      const p1Id = randomUUID();
      const p2Id = randomUUID();
      const p3Id = randomUUID();
      const p1Email = `s6-p1-${randomUUID().slice(0, 6)}@example.com`;
      const p2Email = `s6-p2-${randomUUID().slice(0, 6)}@example.com`;
      const p3Email = `s6-p3-${randomUUID().slice(0, 6)}@example.com`;

      await admin.from("people").insert([
        {
          id: p1Id,
          org_id: orgId,
          first_name: "OriginalFirst",
          last_name: "OriginalLast",
          email: p1Email,
          phone: "+12025550111",
          reminders_opt_out: true,
          sms_consent: true,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: p1Id,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
        {
          id: p2Id,
          org_id: orgId,
          first_name: "Second",
          last_name: "Confirmed",
          email: p2Email,
          phone: null,
          reminders_opt_out: false,
          sms_consent: false,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: p2Id,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
        {
          id: p3Id,
          org_id: orgId,
          first_name: "Already",
          last_name: "Cancelled",
          email: p3Email,
          phone: null,
          reminders_opt_out: false,
          sms_consent: false,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: p3Id,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
      ]);

      const { data: seededRsvps } = await admin
        .from("rsvps")
        .insert([
          { org_id: orgId, event_id: eventId, shift_id: activeShiftId, person_id: p1Id, status: "confirmed" },
          { org_id: orgId, event_id: eventId, shift_id: activeShiftId, person_id: p2Id, status: "confirmed" },
          { org_id: orgId, event_id: eventId, shift_id: activeShiftId, person_id: p3Id, status: "cancelled" },
        ])
        .select("id, person_id");

      const r1Id = seededRsvps!.find((r) => r.person_id === p1Id)!.id;
      const r2Id = seededRsvps!.find((r) => r.person_id === p2Id)!.id;
      const r3Id = seededRsvps!.find((r) => r.person_id === p3Id)!.id;

      const jar = await signInUserViaMagicLink(organizerEmail);

      // 1. Walk-in for existing confirmed p1 updates RSVP to attended WITHOUT duplicating
      //    and preserves first_name, last_name, non-null phone, reminders_opt_out, sms_consent!
      const walkExistingRes = await walkInPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/walk-in`,
          {
            method: "POST",
            jar,
            json: {
              first_name: "AttemptOverwrite",
              last_name: "Name",
              email: p1Email.toUpperCase(),
              phone: "+12025550999",
            },
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(walkExistingRes.status).toBe(201);
      const walkExistingBody = (await walkExistingRes.json()) as {
        rsvp: { rsvp_id: string; person_id: string; status: string; was_existing_rsvp: boolean };
      };
      expect(walkExistingBody.rsvp).toEqual({
        rsvp_id: r1Id,
        person_id: p1Id,
        status: "attended",
        was_existing_rsvp: true,
      });

      const { data: p1After } = await admin
        .from("people")
        .select("first_name, last_name, phone, reminders_opt_out, sms_consent")
        .eq("id", p1Id)
        .single();
      expect(p1After).toEqual({
        first_name: "OriginalFirst",
        last_name: "OriginalLast",
        phone: "+12025550111",
        reminders_opt_out: true,
        sms_consent: true,
      });

      // 2. Walk-in for brand-new email BYPASSES capacity = 1 and inserts attended RSVP.
      const newWalkEmail = `s6-new-${randomUUID().slice(0, 6)}@example.com`;
      const walkNewRes = await walkInPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/walk-in`,
          {
            method: "POST",
            jar,
            json: {
              first_name: "New",
              last_name: "WalkIn",
              email: newWalkEmail,
              phone: "+12025550222",
            },
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(walkNewRes.status).toBe(201);
      const walkNewBody = (await walkNewRes.json()) as {
        rsvp: { status: string; was_existing_rsvp: boolean };
      };
      expect(walkNewBody.rsvp.status).toBe("attended");
      expect(walkNewBody.rsvp.was_existing_rsvp).toBe(false);

      // 3. Walk-in on cancelled shift is rejected (409).
      const walkCancelledRes = await walkInPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${cancelledShiftId}/walk-in`,
          {
            method: "POST",
            jar,
            json: {
              first_name: "Nope",
              last_name: "Cancelled",
              email: `nope-${randomUUID().slice(0, 6)}@example.com`,
            },
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: cancelledShiftId }) },
      );
      expect(walkCancelledRes.status).toBe(409);

      // 4. Individual attendance PATCH rejects cancelled RSVP (409).
      const patchCancelledRes = await rsvpPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/rsvps/${r3Id}`, {
          method: "PATCH",
          jar,
          json: { status: "attended" },
        }),
        { params: Promise.resolve({ orgSlug, eventId, rsvpId: r3Id }) },
      );
      expect(patchCancelledRes.status).toBe(409);

      // 5. Bulk no-show marks remaining confirmed (r2) as no_show, preserving attended (r1) & cancelled (r3).
      const bulkRes = await bulkNoShowPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/bulk-no-show`,
          { method: "POST", jar },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(bulkRes.status).toBe(200);
      expect(((await bulkRes.json()) as { updated_count: number }).updated_count).toBe(1);

      const { data: statusesAfterBulk } = await admin
        .from("rsvps")
        .select("id, status")
        .in("id", [r1Id, r2Id, r3Id]);
      expect(statusesAfterBulk?.find((r) => r.id === r1Id)?.status).toBe("attended");
      expect(statusesAfterBulk?.find((r) => r.id === r2Id)?.status).toBe("no_show");
      expect(statusesAfterBulk?.find((r) => r.id === r3Id)?.status).toBe("cancelled");

      // 6. Individual attendance PATCH toggles r2 back to confirmed, then walk-in on no_show updates cleanly.
      const patchConfirmedRes = await rsvpPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/rsvps/${r2Id}`, {
          method: "PATCH",
          jar,
          json: { status: "confirmed" },
        }),
        { params: Promise.resolve({ orgSlug, eventId, rsvpId: r2Id }) },
      );
      expect(patchConfirmedRes.status).toBe(200);

      // 7. Mark r2 no_show, then record walk-in for p2 (with null phone originally -> fills phone!) -> updates to attended without duplicate.
      await rsvpPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/rsvps/${r2Id}`, {
          method: "PATCH",
          jar,
          json: { status: "no_show" },
        }),
        { params: Promise.resolve({ orgSlug, eventId, rsvpId: r2Id }) },
      );
      const walkNoShowRes = await walkInPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/walk-in`,
          {
            method: "POST",
            jar,
            json: {
              first_name: "Second",
              last_name: "Confirmed",
              email: p2Email,
              phone: "+12025550333",
            },
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(walkNoShowRes.status).toBe(201);
      const walkNoShowBody = (await walkNoShowRes.json()) as {
        rsvp: { rsvp_id: string; was_existing_rsvp: boolean; status: string };
      };
      expect(walkNoShowBody.rsvp).toMatchObject({
        rsvp_id: r2Id,
        was_existing_rsvp: true,
        status: "attended",
      });
      const { data: p2After } = await admin
        .from("people")
        .select("phone")
        .eq("id", p2Id)
        .single();
      expect(p2After?.phone).toBe("+12025550333");

      // 8. Suspend org -> walk-in, attendance PATCH, and bulk no-show ALL return 403 org_suspended.
      await admin.from("orgs").update({ status: "suspended", suspended_at: new Date().toISOString() }).eq("id", orgId);
      const suspWalk = await walkInPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/walk-in`,
          {
            method: "POST",
            jar,
            json: { first_name: "S", last_name: "U", email: "su@example.com" },
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(suspWalk.status).toBe(403);
      const suspPatch = await rsvpPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/rsvps/${r1Id}`, {
          method: "PATCH",
          jar,
          json: { status: "no_show" },
        }),
        { params: Promise.resolve({ orgSlug, eventId, rsvpId: r1Id }) },
      );
      expect(suspPatch.status).toBe(403);
      const suspBulk = await bulkNoShowPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${activeShiftId}/bulk-no-show`,
          { method: "POST", jar },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: activeShiftId }) },
      );
      expect(suspBulk.status).toBe(403);
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(organizerUserId);
    }
  });
});
