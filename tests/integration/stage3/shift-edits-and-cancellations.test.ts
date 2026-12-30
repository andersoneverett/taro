import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { POST as cancelEventPost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/cancel/route";
import { POST as cancelShiftPost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/cancel/route";
import { PATCH as shiftPatch } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { makeRequest, signInUserViaMagicLink } from "../stage2/helpers";

const TEST_SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 3 shift edits, cancellation lifecycle, sequence bumps, and outbox payloads", () => {
  it("handles capacity drop, shift time edits, shift cancel, and event cancel while preserving past attended/no_show", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s3life");
    const organizerEmail = `s3-life-${randomUUID()}@example.com`;
    const organizerUser = (
      await admin.auth.admin.createUser({
        email: organizerEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 3 Lifecycle Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin
      .from("memberships")
      .insert({ org_id: orgId, user_id: organizerUser, role: "organizer" });

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Multi-Shift Lifecycle Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "50 Civic Center Dr",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const nowMs = Date.now();
      const pastShiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(nowMs - 48 * 3600_000).toISOString(),
            ends_at: new Date(nowMs - 46 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const futureShift1Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(nowMs + 48 * 3600_000).toISOString(),
            ends_at: new Date(nowMs + 50 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const futureShift2Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: new Date(nowMs + 72 * 3600_000).toISOString(),
            ends_at: new Date(nowMs + 74 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const p1Id = randomUUID();
      const p2Id = randomUUID();
      const p3Id = randomUUID();
      await admin.from("people").insert([
        {
          id: p1Id,
          org_id: orgId,
          first_name: "Alice",
          last_name: "Past",
          email: `p1-${randomUUID()}@example.com`,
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
          first_name: "Bob",
          last_name: "Future",
          email: `p2-${randomUUID()}@example.com`,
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
          first_name: "Carol",
          last_name: "Both",
          email: `p3-${randomUUID()}@example.com`,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: p3Id,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
      ]);

      const p2TokenId = randomUUID();
      const p3TokenId = randomUUID();
      await admin.from("event_manage_tokens").insert([
        {
          id: p2TokenId,
          org_id: orgId,
          event_id: eventId,
          person_id: p2Id,
          token_hash: deriveVersionedToken({
            purpose: "manage",
            keyVersion: 1,
            rowId: p2TokenId,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
        {
          id: p3TokenId,
          org_id: orgId,
          event_id: eventId,
          person_id: p3Id,
          token_hash: deriveVersionedToken({
            purpose: "manage",
            keyVersion: 1,
            rowId: p3TokenId,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
      ]);

      const { data: rsvps } = await admin
        .from("rsvps")
        .insert([
          // Past shift: attended & no_show (MUST be preserved on cancel_event!)
          { org_id: orgId, event_id: eventId, shift_id: pastShiftId, person_id: p1Id, status: "attended" },
          { org_id: orgId, event_id: eventId, shift_id: pastShiftId, person_id: p2Id, status: "no_show" },
          // Future shift 1: two confirmed RSVPs (p2, p3)
          { org_id: orgId, event_id: eventId, shift_id: futureShift1Id, person_id: p2Id, status: "confirmed" },
          { org_id: orgId, event_id: eventId, shift_id: futureShift1Id, person_id: p3Id, status: "confirmed" },
          // Future shift 2: one confirmed RSVP (p3) + one cancelled (p1)
          { org_id: orgId, event_id: eventId, shift_id: futureShift2Id, person_id: p3Id, status: "confirmed" },
          { org_id: orgId, event_id: eventId, shift_id: futureShift2Id, person_id: p1Id, status: "cancelled" },
        ])
        .select("id, shift_id, person_id, status");

      const attendedId = rsvps!.find((r) => r.status === "attended")!.id;
      const noShowId = rsvps!.find((r) => r.status === "no_show")!.id;

      const jar = await signInUserViaMagicLink(organizerEmail);

      // Batch C3b update_shift_settings invariant: lowering capacity below existing active signups (2 -> 1)
      // is rejected with 409 capacity_below_active_rsvps and leaves all confirmed RSVPs intact.
      const capRes = await shiftPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${futureShift1Id}`, {
          method: "PATCH",
          jar,
          json: { capacity: 1 },
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: futureShift1Id }) },
      );
      expect(capRes.status).toBe(409);
      expect((await capRes.json()).code).toBe("capacity_below_active_rsvps");
      const { count: stillConfirmedAfterCapDrop } = await admin
        .from("rsvps")
        .select("id", { count: "exact", head: true })
        .eq("shift_id", futureShift1Id)
        .eq("status", "confirmed");
      expect(stillConfirmedAfterCapDrop).toBe(2);

      // 1. update_shift_times increments sequence (0 -> 1) and queues shift_changed outbox rows
      const newStart = new Date(nowMs + 52 * 3600_000).toISOString();
      const newEnd = new Date(nowMs + 54 * 3600_000).toISOString();
      const timeRes = await shiftPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${futureShift1Id}`, {
          method: "PATCH",
          jar,
          json: { starts_at: newStart, ends_at: newEnd },
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: futureShift1Id }) },
      );
      expect(timeRes.status).toBe(200);
      const timeData = (await timeRes.json()) as {
        shift: { sequence: number };
        queued_outbox_count: number;
      };
      expect(timeData.shift.sequence).toBe(1);
      expect(timeData.queued_outbox_count).toBe(2);

      const { data: shiftChangedRows } = await admin
        .from("email_outbox")
        .select("person_id, kind, payload")
        .eq("event_id", eventId)
        .eq("kind", "shift_changed");
      expect(shiftChangedRows?.length).toBe(2);
      const p2Changed = shiftChangedRows!.find((r) => r.person_id === p2Id)!;
      expect(p2Changed.payload).toMatchObject({
        ics_method: "REQUEST",
        manage_token_id: p2TokenId,
        shift_ids: [futureShift1Id],
      });

      // 2. cancel_shift bumps sequence (1 -> 2), queues shift_cancelled w/ .ics metadata, cancels future confirmed RSVPs
      const cancelShiftRes = await cancelShiftPost(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/shifts/${futureShift1Id}/cancel`,
          { method: "POST", jar },
        ),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: futureShift1Id }) },
      );
      expect(cancelShiftRes.status).toBe(200);
      const cancelShiftData = (await cancelShiftRes.json()) as {
        result: {
          sequence: number;
          cancelled_rsvp_count: number;
          queued_outbox_count: number;
        };
      };
      expect(cancelShiftData.result.sequence).toBe(2);
      expect(cancelShiftData.result.cancelled_rsvp_count).toBe(2);
      expect(cancelShiftData.result.queued_outbox_count).toBe(2);

      const { data: shiftCancelOutbox } = await admin
        .from("email_outbox")
        .select("person_id, payload")
        .eq("event_id", eventId)
        .eq("kind", "shift_cancelled");
      const p3ShiftCancelPayload = shiftCancelOutbox!.find((r) => r.person_id === p3Id)!
        .payload as {
        ics_method: string;
        manage_token_id: string;
        shift_ids: string[];
        shifts: Array<{ shift_id: string; sequence: number; starts_at: string; ends_at: string }>;
      };
      expect(p3ShiftCancelPayload.ics_method).toBe("CANCEL");
      expect(p3ShiftCancelPayload.manage_token_id).toBe(p3TokenId);
      expect(p3ShiftCancelPayload.shift_ids).toEqual([futureShift1Id]);
      expect(p3ShiftCancelPayload.shifts[0]!.sequence).toBe(2);
      expect(Date.parse(p3ShiftCancelPayload.shifts[0]!.starts_at)).toBe(Date.parse(newStart));
      expect(Date.parse(p3ShiftCancelPayload.shifts[0]!.ends_at)).toBe(Date.parse(newEnd));

      // Edge Case #2: Editing a cancelled shift MUST be rejected (409 shift_cancelled)
      const editCancelledShift = await shiftPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${futureShift1Id}`, {
          method: "PATCH",
          jar,
          json: { capacity: 5 },
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: futureShift1Id }) },
      );
      expect(editCancelledShift.status).toBe(409);
      expect(((await editCancelledShift.json()) as { code?: string }).code).toBe(
        "shift_cancelled",
      );

      // 3. cancel_event cancels remaining future confirmed RSVP (p3 on futureShift2),
      //    queues consolidated event_cancelled with incremented sequence,
      //    and PRESERVES past attended & no_show RSVPs!
      const cancelEventRes = await cancelEventPost(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/cancel`, {
          method: "POST",
          jar,
        }),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(cancelEventRes.status).toBe(200);
      const cancelEventData = (await cancelEventRes.json()) as {
        result: {
          cancelled_shift_count: number;
          cancelled_rsvp_count: number;
          queued_outbox_count: number;
        };
      };
      expect(cancelEventData.result.cancelled_rsvp_count).toBe(1);
      expect(cancelEventData.result.queued_outbox_count).toBe(1);

      const { data: evCancelOutbox } = await admin
        .from("email_outbox")
        .select("person_id, payload")
        .eq("event_id", eventId)
        .eq("kind", "event_cancelled");
      expect(evCancelOutbox?.length).toBe(1);
      const p3EventCancelPayload = evCancelOutbox![0]!.payload as {
        ics_method: string;
        manage_token_id: string;
        shift_ids: string[];
        shifts: Array<{ shift_id: string; sequence: number; starts_at: string; ends_at: string }>;
      };
      expect(p3EventCancelPayload.ics_method).toBe("CANCEL");
      expect(p3EventCancelPayload.manage_token_id).toBe(p3TokenId);
      expect(p3EventCancelPayload.shift_ids).toEqual([futureShift2Id]);
      expect(p3EventCancelPayload.shifts[0]!.sequence).toBe(1);

      // Verify past attended & no_show records are 100% preserved
      const { data: preserved } = await admin
        .from("rsvps")
        .select("id, status")
        .in("id", [attendedId, noShowId]);
      expect(preserved?.find((r) => r.id === attendedId)?.status).toBe("attended");
      expect(preserved?.find((r) => r.id === noShowId)?.status).toBe("no_show");
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(organizerUser);
    }
  });
});
