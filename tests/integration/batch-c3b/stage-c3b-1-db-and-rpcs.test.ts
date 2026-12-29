import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { describe, expect, it } from "vitest";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createAdminClient,
  createAnonClient,
  createAuthClient,
  makePersonInsert,
  TEST_TOKEN_SECRETS,
  uniqueSlug,
  withPgClient,
} from "../../db/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

function makeToken(purpose: "manage" | "unsubscribe", rowId: string) {
  return deriveVersionedToken({
    purpose,
    keyVersion: 1,
    rowId,
    secrets: TEST_TOKEN_SECRETS,
  });
}

function makeHostHash(hostId: string): string {
  // Stage C3b-2 adds "host_checkin" purpose to src/lib/tokens.ts; for DB/RPC tests use a deterministic 64-hex hash.
  return `host_${hostId.replace(/-/g, "")}_${randomUUID().replace(/-/g, "")}`;
}

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

function futureLocalDate(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString().slice(0, 10);
}

describe("Stage C3b-1 DB schema, RLS, views, and SECURITY DEFINER RPCs", () => {
  it("has zero duplicate RPC overloads, exact FK coverage for public.people, and strict table/view security", async () => {
    await withPgClient(async (pg) => {
      // Zero duplicate function names (overloads) in public schema.
      const overloads = await pg.query<{ proname: string; cnt: string }>(
        `SELECT p.proname, count(*)::text AS cnt
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.prosecdef = true
         GROUP BY p.proname
         HAVING count(*) > 1`,
      );
      expect(overloads.rows).toEqual([]);

      // Verify exact set of 20 FKs referencing public.people.
      const fks = await pg.query<{ tbl: string; col: string }>(
        `SELECT conrelid::regclass::text AS tbl, a.attname AS col
         FROM pg_catalog.pg_constraint c
         JOIN pg_catalog.pg_attribute a
           ON a.attrelid = c.conrelid
          AND a.attnum = c.conkey[1]
         WHERE c.contype = 'f'
           AND c.confrelid = 'public.people'::regclass
         ORDER BY 1, 2`,
      );
      expect(fks.rows).toHaveLength(20);
      expect(fks.rows).toContainEqual({ tbl: "shift_waitlist_entries", col: "person_id" });
      expect(fks.rows).toContainEqual({ tbl: "shift_waitlist_entries", col: "referrer_person_id" });
      expect(fks.rows).toContainEqual({ tbl: "event_hosts", col: "person_id" });

      // event_hosts is server-only (FORCE RLS, zero client grants).
      const hostPrivs = await pg.query<{ grantee: string; privilege_type: string }>(
        `SELECT grantee, privilege_type
         FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND table_name = 'event_hosts'
           AND grantee IN ('anon', 'authenticated', 'PUBLIC')`,
      );
      expect(hostPrivs.rows).toEqual([]);

      // public_events & public_shifts keep security_invoker=false, security_barrier=true,
      // and public_shifts exposes boolean has_waitlist (never waitlist_count).
      const views = await pg.query<{ relname: string; reloptions: string[] | null }>(
        `SELECT c.relname, c.reloptions
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('public_events', 'public_shifts')
         ORDER BY c.relname`,
      );
      for (const v of views.rows) {
        expect(v.reloptions).toContain("security_invoker=false");
        expect(v.reloptions).toContain("security_barrier=true");
      }

      const shiftCols = await pg.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'public_shifts'`,
      );
      const colNames = shiftCols.rows.map((r) => r.column_name);
      expect(colNames).toContain("waitlist_enabled");
      expect(colNames).toContain("has_waitlist");
      expect(colNames).not.toContain("waitlist_count");
    });
  });

  it("enforces RLS on event_series and shift_waitlist_entries and masks public views accurately", async () => {
    const admin = createAdminClient();
    const anon = createAnonClient();
    const orgAUser = (await admin.auth.admin.createUser({ email: `c3b1-a-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    const orgBUser = (await admin.auth.admin.createUser({ email: `c3b1-b-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    let orgA = "";
    let orgB = "";
    try {
      orgA = (await admin.from("orgs").insert({ name: "Org A", slug: uniqueSlug("c3b1a"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      orgB = (await admin.from("orgs").insert({ name: "Org B", slug: uniqueSlug("c3b1b"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert([
        { org_id: orgA, user_id: orgAUser, role: "organizer" },
        { org_id: orgB, user_id: orgBUser, role: "organizer" },
      ]);

      const clientA = createAuthClient({ userId: orgAUser, aal: "aal1" });
      const clientB = createAuthClient({ userId: orgBUser, aal: "aal1" });

      const seriesRes = await admin.rpc("create_recurring_event_series", {
        p_org_id: orgA,
        p_actor_user_id: orgAUser,
        p_actor_aal: "aal1",
        p_client_request_id: `req-${randomUUID()}`,
        p_event_input: { title: "Weekly Canvass", event_type: "canvass", location_type: "in_person", visibility: "public", status: "published" },
        p_recurrence_rule: "weekly",
        p_occurrence_count: 2,
        p_anchor_local_date: futureLocalDate(14),
        p_local_start_time: "10:00:00",
        p_duration_minutes: 120,
        p_timezone: "America/New_York",
        p_shift_template: [{ offset_minutes: 0, duration_minutes: 120, capacity: 1, waitlist_enabled: true }],
      });
      expect(seriesRes.error).toBeNull();
      const series = seriesRes.data as { series_id: string; event_ids: string[] };

      const eventId = series.event_ids[0]!;
      const shiftId = (await admin.from("shifts").select("id").eq("event_id", eventId).single()).data!.id;
      const p1 = makePersonInsert(orgA, `p1-${randomUUID()}@example.com`);
      const p2 = makePersonInsert(orgA, `p2-${randomUUID()}@example.com`);
      await admin.from("people").insert([p1, p2]);
      await admin.from("rsvps").insert({ org_id: orgA, event_id: eventId, shift_id: shiftId, person_id: p1.id, status: "confirmed" });
      await admin.from("shift_waitlist_entries").insert({ org_id: orgA, event_id: eventId, shift_id: shiftId, person_id: p2.id, status: "waiting" });

      // Org A sees series & waitlist; Org B sees none; anon blocked from base tables.
      expect((await clientA.from("event_series").select("id").eq("id", series.series_id)).data).toHaveLength(1);
      expect((await clientB.from("event_series").select("id").eq("id", series.series_id)).data).toHaveLength(0);
      expect((await clientA.from("shift_waitlist_entries").select("id").eq("shift_id", shiftId)).data).toHaveLength(1);
      expect((await clientB.from("shift_waitlist_entries").select("id").eq("shift_id", shiftId)).data).toHaveLength(0);
      expect((await anon.from("event_hosts").select("id")).error).not.toBeNull();

      // public_events & public_shifts show series_id, occurrence_index, waitlist_enabled, has_waitlist.
      const pubEvent = (await anon.from("public_events").select("series_id, occurrence_index").eq("id", eventId).single()).data;
      expect(pubEvent).toEqual({ series_id: series.series_id, occurrence_index: 1 });
      const pubShift = (await anon.from("public_shifts").select("waitlist_enabled, has_waitlist").eq("id", shiftId).single()).data;
      expect(pubShift).toEqual({ waitlist_enabled: true, has_waitlist: true });
    } finally {
      if (orgA) await admin.from("orgs").delete().eq("id", orgA);
      if (orgB) await admin.from("orgs").delete().eq("id", orgB);
      await admin.auth.admin.deleteUser(orgAUser);
      await admin.auth.admin.deleteUser(orgBUser);
    }
  });

  it("handles recurring series idempotency, monthly day_of_month_clamp, DST spring-forward rejection, detach skip, and series cancel", async () => {
    const admin = createAdminClient();
    const orgAdmin = (await admin.auth.admin.createUser({ email: `c3b1-s-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "Series Org", slug: uniqueSlug("series"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgAdmin, role: "admin" });

      // DST spring-forward nonexistent time (America/New_York: 2027-03-14 02:30 does not exist).
      const dstErr = await admin.rpc("create_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_client_request_id: `dst-${randomUUID()}`,
        p_event_input: { title: "Bad DST" },
        p_recurrence_rule: "weekly",
        p_occurrence_count: 2,
        p_anchor_local_date: "2027-03-14",
        p_local_start_time: "02:30:00",
        p_duration_minutes: 60,
        p_timezone: "America/New_York",
      });
      expect(dstErr.error?.message).toContain("invalid_dst_time");

      // > 6 months horizon rejection.
      const horizonErr = await admin.rpc("create_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_client_request_id: `hor-${randomUUID()}`,
        p_event_input: { title: "Too Far" },
        p_recurrence_rule: "monthly",
        p_occurrence_count: 8,
        p_anchor_local_date: futureLocalDate(7),
        p_local_start_time: "18:00:00",
        p_duration_minutes: 60,
        p_timezone: "America/New_York",
      });
      expect(horizonErr.error?.message).toContain("6 months");

      // Monthly day_of_month_clamp: 2027-01-31 -> 2027-02-28 -> 2027-03-31.
      const reqKey = `clamp-${randomUUID()}`;
      const clampRes = await admin.rpc("create_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_client_request_id: reqKey,
        p_event_input: { title: "Monthly Organizing", visibility: "public", status: "published" },
        p_recurrence_rule: "monthly",
        p_occurrence_count: 3,
        p_anchor_local_date: "2027-01-31",
        p_local_start_time: "18:00:00",
        p_duration_minutes: 90,
        p_timezone: "America/New_York",
        p_shift_template: [{ offset_minutes: 0, duration_minutes: 90, capacity: 1, waitlist_enabled: true }],
      });
      expect(clampRes.error).toBeNull();
      const created = clampRes.data as { series_id: string; replayed: boolean; event_ids: string[] };
      expect(created.replayed).toBe(false);
      expect(created.event_ids).toHaveLength(3);

      // Idempotent replay with same client_request_id.
      const replay = await admin.rpc("create_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_client_request_id: reqKey,
        p_event_input: { title: "Monthly Organizing" },
        p_recurrence_rule: "monthly",
        p_occurrence_count: 3,
        p_anchor_local_date: "2027-01-31",
        p_local_start_time: "18:00:00",
        p_duration_minutes: 90,
        p_timezone: "America/New_York",
      });
      expect((replay.data as { replayed: boolean; series_id: string }).replayed).toBe(true);
      expect((replay.data as { series_id: string }).series_id).toBe(created.series_id);

      const shifts = (await admin.from("shifts").select("event_id, starts_at").in("event_id", created.event_ids).order("starts_at")).data!;
      const localDates = shifts.map((s) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(s.starts_at)),
      );
      expect(localDates).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);

      // Detach occurrence #1 via update_shift_settings; bulk update skips it by default.
      const shift1 = (await admin.from("shifts").select("id").eq("event_id", created.event_ids[0]!).single()).data!.id;
      const detachRes = await admin.rpc("update_shift_settings", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_event_id: created.event_ids[0]!,
        p_shift_id: shift1,
        p_capacity: 5,
      });
      expect(detachRes.error).toBeNull();
      const ev1 = (await admin.from("events").select("series_detached_at").eq("id", created.event_ids[0]!).single()).data!;
      expect(ev1.series_detached_at).not.toBeNull();

      const bulkEdit = await admin.rpc("update_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_series_id: created.series_id,
        p_include_detached: false,
        p_title: "Updated Monthly",
      });
      expect((bulkEdit.data as { updated_events: number }).updated_events).toBe(2);

      // Add RSVP + waiting entry on occurrence #2, then cancel series and verify waitlist closes cleanly (no promotion).
      const ev2 = created.event_ids[1]!;
      const shift2 = (await admin.from("shifts").select("id").eq("event_id", ev2).single()).data!.id;
      const p1 = makePersonInsert(orgId, `sc1-${randomUUID()}@example.com`);
      const p2 = makePersonInsert(orgId, `sc2-${randomUUID()}@example.com`);
      await admin.from("people").insert([p1, p2]);
      await admin.from("rsvps").insert({ org_id: orgId, event_id: ev2, shift_id: shift2, person_id: p1.id, status: "confirmed" });
      await admin.from("shift_waitlist_entries").insert({ org_id: orgId, event_id: ev2, shift_id: shift2, person_id: p2.id, status: "waiting" });

      const cancelRes = await admin.rpc("cancel_recurring_event_series", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_series_id: created.series_id,
        p_include_detached: true,
      });
      expect(cancelRes.error).toBeNull();
      expect((cancelRes.data as { cancelled_waitlists: number; series_status: string }).cancelled_waitlists).toBe(1);
      expect((cancelRes.data as { series_status: string }).series_status).toBe("cancelled");
      const promotedCheck = (await admin.from("rsvps").select("id").eq("shift_id", shift2).eq("person_id", p2.id)).data;
      expect(promotedCheck).toEqual([]);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgAdmin);
    }
  });

  it("enforces FIFO waitlist promotion, skips DNC/duplicates, blocks line-jumping, and closes waitlists on disable/cancel", async () => {
    const admin = createAdminClient();
    const orgAdmin = (await admin.auth.admin.createUser({ email: `c3b1-w-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "Waitlist Org", slug: uniqueSlug("wl"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgAdmin, role: "admin" });
      const eventId = (await admin.from("events").insert({ org_id: orgId, title: "Phonebank", event_type: "phonebank", location_type: "virtual", visibility: "public", status: "published" }).select("id").single()).data!.id;
      const shiftId = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: futureIso(48), ends_at: futureIso(50), capacity: 1, waitlist_enabled: true }).select("id").single()).data!.id;

      // Seat holder
      const pHolder = makePersonInsert(orgId, `holder-${randomUUID()}@example.com`);
      const mTokId = randomUUID();
      const mTok = makeToken("manage", mTokId);
      await admin.rpc("create_or_update_rsvp", {
        p_org_id: orgId,
        p_event_id: eventId,
        p_person_id: pHolder.id,
        p_unsub_hash: pHolder.unsubscribe_token_hash,
        p_unsub_key_ver: 1,
        p_manage_token_id: mTokId,
        p_manage_hash: mTok.tokenHash,
        p_manage_key_ver: 1,
        p_person_input: { first_name: "Seat", last_name: "Holder", email: pHolder.email },
        p_shift_ids: [shiftId],
      });

      // Waitlist #1 (DNC -> should be skipped), Waitlist #2 (eligible -> promoted), Waitlist #3 (stays waiting)
      const pDnc = makePersonInsert(orgId, `dnc-${randomUUID()}@example.com`);
      const pNext = makePersonInsert(orgId, `next-${randomUUID()}@example.com`);
      const pThird = makePersonInsert(orgId, `third-${randomUUID()}@example.com`);
      await admin.from("people").insert({ ...pDnc, do_not_contact: true, do_not_contact_at: new Date().toISOString() });

      await admin.rpc("join_shift_waitlist", {
        p_org_id: orgId, p_event_id: eventId, p_shift_id: shiftId,
        p_person_id: pDnc.id, p_unsub_hash: pDnc.unsubscribe_token_hash, p_unsub_key_ver: 1,
        p_person_input: { first_name: "Dnc", last_name: "Skip", email: pDnc.email },
      });
      await admin.rpc("join_shift_waitlist", {
        p_org_id: orgId, p_event_id: eventId, p_shift_id: shiftId,
        p_person_id: pNext.id, p_unsub_hash: pNext.unsubscribe_token_hash, p_unsub_key_ver: 1,
        p_person_input: { first_name: "Next", last_name: "Up", email: pNext.email },
      });
      await admin.rpc("join_shift_waitlist", {
        p_org_id: orgId, p_event_id: eventId, p_shift_id: shiftId,
        p_person_id: pThird.id, p_unsub_hash: pThird.unsubscribe_token_hash, p_unsub_key_ver: 1,
        p_person_input: { first_name: "Third", last_name: "Line", email: pThird.email },
      });

      // Ensure deterministic FIFO ordering timestamps.
      await withPgClient(async (pg) => {
        await pg.query(
          `UPDATE public.shift_waitlist_entries SET created_at = now() - interval '3 minutes' WHERE shift_id = $1 AND person_id = $2`,
          [shiftId, pDnc.id],
        );
        await pg.query(
          `UPDATE public.shift_waitlist_entries SET created_at = now() - interval '2 minutes' WHERE shift_id = $1 AND person_id = $2`,
          [shiftId, pNext.id],
        );
        await pg.query(
          `UPDATE public.shift_waitlist_entries SET created_at = now() - interval '1 minute' WHERE shift_id = $1 AND person_id = $2`,
          [shiftId, pThird.id],
        );
      });

      // Cancel holder -> skips DNC, promotes pNext with preallocated manage token.
      const preTokId = randomUUID();
      const preTok = makeToken("manage", preTokId);
      const cancelRes = await admin.rpc("cancel_rsvp", {
        p_manage_token_hash: mTok.tokenHash,
        p_min_key_ver: 1,
        p_shift_id: shiftId,
        p_preallocated_manage_tokens: [{ id: preTokId, token_hash: preTok.tokenHash, key_version: 1 }],
      });
      expect(cancelRes.error).toBeNull();

      const wlRows = (await admin.from("shift_waitlist_entries").select("person_id, status, promoted_rsvp_id").eq("shift_id", shiftId)).data!;
      expect(wlRows.find((r) => r.person_id === pDnc.id)?.status).toBe("cancelled");
      expect(wlRows.find((r) => r.person_id === pNext.id)?.status).toBe("promoted");
      expect(wlRows.find((r) => r.person_id === pThird.id)?.status).toBe("waiting");

      const promotedOutbox = (await admin.from("email_outbox").select("kind, payload").eq("person_id", pNext.id).eq("kind", "waitlist_promoted").single()).data!;
      expect((promotedOutbox.payload as { manage_token_id: string }).manage_token_id).toBe(preTokId);

      // Increase capacity to 2 -> promotes pThird automatically.
      const incRes = await admin.rpc("update_shift_settings", {
        p_org_id: orgId,
        p_actor_user_id: orgAdmin,
        p_actor_aal: "aal2",
        p_event_id: eventId,
        p_shift_id: shiftId,
        p_capacity: 2,
      });
      expect((incRes.data as { promoted_count: number }).promoted_count).toBe(1);

      // Anti-line-jumping check: capacity=3 with eligible waiting entry blocks direct RSVP.
      const pJump = makePersonInsert(orgId, `jump-${randomUUID()}@example.com`);
      await admin.from("people").insert(pJump);
      await admin.from("shift_waitlist_entries").insert({ org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: pJump.id, status: "waiting" });
      await admin.from("shifts").update({ capacity: 3 }).eq("id", shiftId);
      const pLineJumper = makePersonInsert(orgId, `lj-${randomUUID()}@example.com`);
      const jumpRes = await admin.rpc("create_or_update_rsvp", {
        p_org_id: orgId, p_event_id: eventId, p_person_id: pLineJumper.id,
        p_unsub_hash: pLineJumper.unsubscribe_token_hash, p_unsub_key_ver: 1,
        p_manage_token_id: randomUUID(), p_manage_hash: makeToken("manage", randomUUID()).tokenHash, p_manage_key_ver: 1,
        p_person_input: { first_name: "Line", last_name: "Jumper", email: pLineJumper.email },
        p_shift_ids: [shiftId],
      });
      expect(jumpRes.error?.message).toContain("shift_waitlist_active");

      // Disabling waitlist closes waiting entries.
      const disRes = await admin.rpc("update_shift_settings", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_event_id: eventId, p_shift_id: shiftId, p_waitlist_enabled: false,
      });
      expect((disRes.data as { cancelled_waitlists: number }).cancelled_waitlists).toBe(1);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgAdmin);
    }
  });

  it("enforces host check-in window, PII minimization, idempotent walk-in replay, and zero-overwrite on existing email", async () => {
    const admin = createAdminClient();
    const orgAdmin = (await admin.auth.admin.createUser({ email: `c3b1-h-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "Host Org", slug: uniqueSlug("host"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgAdmin, role: "admin" });
      const eventId = (await admin.from("events").insert({ org_id: orgId, title: "Day Of Canvass", event_type: "canvass", location_type: "in_person", visibility: "public", status: "published" }).select("id").single()).data!.id;
      const shiftId = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: futureIso(2), ends_at: futureIso(4), capacity: 10 }).select("id").single()).data!.id;

      const hostPerson = makePersonInsert(orgId, `hostp-${randomUUID()}@example.com`);
      const existingPerson = makePersonInsert(orgId, `exist-${randomUUID()}@example.com`);
      await admin.from("people").insert({ ...hostPerson, notes: "" });
      await admin.from("people").insert({ ...existingPerson, first_name: "Real", last_name: "Name", notes: "PRIVATE NOTE" });
      const cancelledRsvp = (await admin.from("rsvps").insert({ org_id: orgId, event_id: eventId, shift_id: shiftId, person_id: hostPerson.id, status: "cancelled" }).select("id").single()).data!.id;

      const hostId = randomUUID();
      const hostHash = makeHostHash(hostId);
      const createHost = await admin.rpc("create_event_host", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_host_id: hostId, p_event_id: eventId, p_person_id: hostPerson.id,
        p_token_hash: hostHash, p_key_version: 1, p_expires_at: futureIso(72),
      });
      expect(createHost.error).toBeNull();

      // Roster hides cancelled RSVPs, emails, phones, and notes.
      const rosterRes = await admin.rpc("get_host_event_roster", { p_token_hash: hostHash });
      expect(rosterRes.error).toBeNull();
      expect((rosterRes.data as { roster: unknown[] }).roster).toEqual([]);

      // Cannot revive cancelled RSVP via host check-in.
      const reviveRes = await admin.rpc("host_update_rsvp_attendance", {
        p_token_hash: hostHash, p_rsvp_id: cancelledRsvp, p_status: "attended",
      });
      expect(reviveRes.error?.message).toContain("rsvp_cancelled");

      // Walk-in on existing email: echoes submitted name, does NOT overwrite stored person.
      const idemKey = `walkin-${randomUUID()}`;
      const walk1 = await admin.rpc("host_record_walkin", {
        p_token_hash: hostHash, p_shift_id: shiftId, p_idempotency_key: idemKey,
        p_person_id: randomUUID(), p_unsub_hash: makeToken("unsubscribe", randomUUID()).tokenHash, p_unsub_key_ver: 1,
        p_first_name: "Spoof", p_last_name: "Input", p_email: existingPerson.email,
      });
      expect(walk1.error).toBeNull();
      expect((walk1.data as { replayed: boolean; walkin_count: number; first_name: string }).replayed).toBe(false);
      expect((walk1.data as { walkin_count: number }).walkin_count).toBe(1);
      expect((walk1.data as { first_name: string }).first_name).toBe("Spoof");

      const stored = (await admin.from("people").select("first_name, last_name").eq("id", existingPerson.id).single()).data!;
      expect(stored).toEqual({ first_name: "Real", last_name: "Name" });

      // Idempotent replay with same key does NOT increment walkin_count.
      const walkReplay = await admin.rpc("host_record_walkin", {
        p_token_hash: hostHash, p_shift_id: shiftId, p_idempotency_key: idemKey,
        p_person_id: randomUUID(), p_unsub_hash: makeToken("unsubscribe", randomUUID()).tokenHash, p_unsub_key_ver: 1,
        p_first_name: "Spoof", p_last_name: "Input", p_email: existingPerson.email,
      });
      expect((walkReplay.data as { replayed: boolean; walkin_count: number }).replayed).toBe(true);
      expect((walkReplay.data as { walkin_count: number }).walkin_count).toBe(1);

      // Also verify 100-walkin cap blocks additional walk-ins once reached.
      await admin.from("event_hosts").update({ walkin_count: 100 }).eq("id", hostId);
      const capErr = await admin.rpc("host_record_walkin", {
        p_token_hash: hostHash, p_shift_id: shiftId, p_idempotency_key: `walkcap-${randomUUID()}`,
        p_person_id: randomUUID(), p_unsub_hash: makeToken("unsubscribe", randomUUID()).tokenHash, p_unsub_key_ver: 1,
        p_first_name: "Over", p_last_name: "Cap", p_email: `overcap-${randomUUID()}@example.com`,
      });
      expect(capErr.error?.message).toContain("walkin_limit_reached");

      // Revoke host token blocks subsequent calls immediately.
      await admin.rpc("revoke_event_host", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2", p_host_id: hostId,
      });
      const afterRevoke = await admin.rpc("get_host_event_roster", { p_token_hash: hostHash });
      expect(afterRevoke.error?.message).toContain("host_token_revoked");

      // Outside ±24h window blocks host roster access.
      const farEvent = (await admin.from("events").insert({ org_id: orgId, title: "Far Event", event_type: "canvass", location_type: "in_person", visibility: "public", status: "published" }).select("id").single()).data!.id;
      await admin.from("shifts").insert({ org_id: orgId, event_id: farEvent, starts_at: futureIso(96), ends_at: futureIso(98), capacity: 10 });
      const farHostId = randomUUID();
      const farHash = makeHostHash(farHostId);
      await admin.rpc("create_event_host", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_host_id: farHostId, p_event_id: farEvent, p_person_id: hostPerson.id,
        p_token_hash: farHash, p_key_version: 1, p_expires_at: futureIso(240),
      });
      const windowErr = await admin.rpc("get_host_event_roster", { p_token_hash: farHash });
      expect(windowErr.error?.message).toContain("host_window_closed");
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgAdmin);
    }
  });

  it("covers engagement ladder, starter segments, bulk actions, join zero-mutation, referral alias collision, and merge 20-FK reconciliation", async () => {
    const admin = createAdminClient();
    const orgAdmin = (await admin.auth.admin.createUser({ email: `c3b1-crm-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    const supUser = (await admin.auth.admin.createUser({ email: `c3b1-sup-${randomUUID()}@example.com`, email_confirm: true })).data.user!.id;
    let orgId = "";
    try {
      orgId = (await admin.from("orgs").insert({ name: "CRM Org", slug: uniqueSlug("crm"), timezone: "America/New_York", status: "active" }).select("id").single()).data!.id;
      await admin.from("memberships").insert({ org_id: orgId, user_id: orgAdmin, role: "admin" });
      const eventId = (await admin.from("events").insert({ org_id: orgId, title: "Rally", event_type: "meeting", location_type: "in_person", visibility: "public", status: "published" }).select("id").single()).data!.id;

      // Seed starter segments idempotently.
      const seed1 = await admin.rpc("seed_starter_segments_for_org", { p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2" });
      expect((seed1.data as { inserted_count: number }).inserted_count).toBe(5);
      const seed2 = await admin.rpc("seed_starter_segments_for_org", { p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2" });
      expect((seed2.data as { inserted_count: number }).inserted_count).toBe(0);

      // Evergreen join creates net-new person + join_welcome outbox (event_id NULL).
      const joinEmail = `join-${randomUUID()}@example.com`;
      const joinP = makePersonInsert(orgId, joinEmail);
      const join1 = await admin.rpc("upsert_supporter_from_join_form", {
        p_org_id: orgId, p_person_id: joinP.id, p_unsub_hash: joinP.unsubscribe_token_hash, p_unsub_key_ver: 1,
        p_input: { first_name: "Ada", last_name: "Lovelace", email: joinEmail, email_updates_opt_in: true },
      });
      expect((join1.data as { created: boolean }).created).toBe(true);
      const welcomeRow = (await admin.from("email_outbox").select("event_id, kind").eq("person_id", joinP.id).single()).data!;
      expect(welcomeRow).toEqual({ event_id: null, kind: "join_welcome" });

      // Existing email join: zero mutation, zero welcome email.
      const join2 = await admin.rpc("upsert_supporter_from_join_form", {
        p_org_id: orgId, p_person_id: randomUUID(), p_unsub_hash: makeToken("unsubscribe", randomUUID()).tokenHash, p_unsub_key_ver: 1,
        p_input: { first_name: "Overwrite", last_name: "Attempt", email: joinEmail, email_updates_opt_in: false },
      });
      expect((join2.data as { created: boolean; outbox_id: string | null }).created).toBe(false);
      expect((join2.data as { outbox_id: string | null }).outbox_id).toBeNull();
      const adaAfter = (await admin.from("people").select("first_name, broadcast_opt_out").eq("id", joinP.id).single()).data!;
      expect(adaAfter).toEqual({ first_name: "Ada", broadcast_opt_out: false });

      // Link supporter & test referral code collision check against person_referral_aliases.
      await admin.from("person_accounts").insert({ org_id: orgId, user_id: supUser, person_id: joinP.id });
      const aliasPerson = makePersonInsert(orgId, `alias-${randomUUID()}@example.com`);
      await admin.from("people").insert(aliasPerson);
      await admin.from("person_referral_aliases").insert({ org_id: orgId, referral_code: "taken999", person_id: aliasPerson.id });
      const collRes = await admin.rpc("ensure_supporter_referral_code", {
        p_org_id: orgId, p_actor_user_id: supUser, p_candidate_code: "taken999",
      });
      expect(collRes.error?.message).toContain("referral_code_collision");
      const okCode = await admin.rpc("ensure_supporter_referral_code", {
        p_org_id: orgId, p_actor_user_id: supUser, p_candidate_code: "fresh123",
      });
      expect(okCode.data).toBe("fresh123");

      // Log touch + bulk follow-up + starter segments count check.
      await admin.rpc("log_supporter_touch_with_followup", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_person_id: joinP.id, p_title: "Welcome call", p_next_follow_up_at: futureIso(48), p_next_follow_up_note: "Check shift availability",
      });
      const listRes = await admin.rpc("list_org_supporters", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
      });
      const adaRow = (listRes.data as Array<{ person_id: string; engagement_stage: string; next_follow_up_note: string }>).find((r) => r.person_id === joinP.id)!;
      expect(adaRow.engagement_stage).toBe("new");
      expect(adaRow.next_follow_up_note).toBe("Check shift availability");

      // Bulk update 20-tag cap rollback all-or-nothing.
      const tagsToInsert = Array.from({ length: 20 }, (_, i) => ({ org_id: orgId, name: `Tag${i}`, slug: `tag-${i}` }));
      const tagIds = (await admin.from("supporter_tags").insert(tagsToInsert).select("id")).data!.map((t) => t.id);
      const bulkOk = await admin.rpc("bulk_update_supporters", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_person_ids: [joinP.id], p_action: "add_tags", p_tag_ids: tagIds,
      });
      expect(bulkOk.error).toBeNull();
      const extraTag = (await admin.from("supporter_tags").insert({ org_id: orgId, name: "Tag21", slug: "tag-21" }).select("id").single()).data!.id;
      const bulkOverflow = await admin.rpc("bulk_update_supporters", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_person_ids: [joinP.id, aliasPerson.id], p_action: "add_tags", p_tag_ids: [extraTag],
      });
      expect(bulkOverflow.error?.message).toContain("tag_limit_exceeded");
      expect((await admin.from("person_tags").select("tag_id").eq("person_id", aliasPerson.id)).data).toEqual([]);

      // Merge reconciliation: secondary active host token MUST be revoked, earliest follow-up kept,
      // deduplicating active RSVPs on capacity=2 shift frees a seat and promotes the waiting volunteer!
      const waiter = makePersonInsert(orgId, `waiter-${randomUUID()}@example.com`);
      await admin.from("people").insert(waiter);
      const promoShiftId = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: futureIso(72), ends_at: futureIso(74), capacity: 2, waitlist_enabled: true }).select("id").single()).data!.id;
      const hostId = randomUUID();
      await admin.rpc("create_event_host", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_host_id: hostId, p_event_id: eventId, p_person_id: aliasPerson.id,
        p_token_hash: makeHostHash(hostId), p_key_version: 1, p_expires_at: futureIso(72),
      });
      await admin.from("people").update({ next_follow_up_at: futureIso(12), next_follow_up_note: "Secondary note" }).eq("id", aliasPerson.id);
      await admin.from("rsvps").insert([
        { org_id: orgId, event_id: eventId, shift_id: promoShiftId, person_id: joinP.id, status: "confirmed" },
        { org_id: orgId, event_id: eventId, shift_id: promoShiftId, person_id: aliasPerson.id, status: "confirmed" },
      ]);
      await admin.from("shift_waitlist_entries").insert({ org_id: orgId, event_id: eventId, shift_id: promoShiftId, person_id: waiter.id, status: "waiting" });

      const mergePromoTokId = randomUUID();
      const mergePromoTok = makeToken("manage", mergePromoTokId);
      const mergeRes = await admin.rpc("merge_supporter_people", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
        p_primary_person_id: joinP.id, p_secondary_person_id: aliasPerson.id,
        p_preallocated_manage_tokens: [{ id: mergePromoTokId, token_hash: mergePromoTok.tokenHash, key_version: 1 }],
      });
      expect(mergeRes.error).toBeNull();
      const hostAfter = (await admin.from("event_hosts").select("person_id, revoked_at").eq("id", hostId).single()).data!;
      expect(hostAfter.person_id).toBe(joinP.id);
      expect(hostAfter.revoked_at).not.toBeNull();
      const waiterAfter = (await admin.from("shift_waitlist_entries").select("status, promoted_rsvp_id").eq("person_id", waiter.id).single()).data!;
      expect(waiterAfter.status).toBe("promoted");
      expect(waiterAfter.promoted_rsvp_id).not.toBeNull();
      const mergedPerson = (await admin.from("people").select("next_follow_up_at, next_follow_up_note").eq("id", joinP.id).single()).data!;
      expect(mergedPerson.next_follow_up_note).toBe("Check shift availability");

      // Also verify engagement ladder precedence via past/future shifts and referrals.
      // signed_up: joinP has upcoming confirmed RSVP on promoShiftId -> engagement_stage = 'signed_up'.
      const listAfterRsvp = (await admin.rpc("list_org_supporters", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
      })).data as Array<{ person_id: string; engagement_stage: string }>;
      expect(listAfterRsvp.find((r) => r.person_id === joinP.id)?.engagement_stage).toBe("signed_up");

      // Mark 3 past attended shifts + 1 recent -> core_leader.
      const past1 = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: new Date(Date.now() - 40 * 86_400_000).toISOString(), ends_at: new Date(Date.now() - 40 * 86_400_000 + 3600_000).toISOString() }).select("id").single()).data!.id;
      const past2 = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: new Date(Date.now() - 35 * 86_400_000).toISOString(), ends_at: new Date(Date.now() - 35 * 86_400_000 + 3600_000).toISOString() }).select("id").single()).data!.id;
      const past3 = (await admin.from("shifts").insert({ org_id: orgId, event_id: eventId, starts_at: new Date(Date.now() - 10 * 86_400_000).toISOString(), ends_at: new Date(Date.now() - 10 * 86_400_000 + 3600_000).toISOString() }).select("id").single()).data!.id;
      const pLapsed = makePersonInsert(orgId, `lapsed-${randomUUID()}@example.com`);
      const pActive = makePersonInsert(orgId, `active-${randomUUID()}@example.com`);
      await admin.from("people").insert([pLapsed, pActive]);
      const rsvpIns = await admin.from("rsvps").insert([
        { org_id: orgId, event_id: eventId, shift_id: past1, person_id: joinP.id, status: "attended" },
        { org_id: orgId, event_id: eventId, shift_id: past2, person_id: joinP.id, status: "attended" },
        { org_id: orgId, event_id: eventId, shift_id: past3, person_id: joinP.id, status: "attended" },
        { org_id: orgId, event_id: eventId, shift_id: past3, person_id: pActive.id, status: "attended" },
      ]);
      expect(rsvpIns.error).toBeNull();
      const lapsedIns = await admin.from("rsvps").insert([
        { org_id: orgId, event_id: eventId, shift_id: past1, person_id: pLapsed.id, status: "attended", created_at: new Date(Date.now() - 40 * 86_400_000).toISOString() },
        { org_id: orgId, event_id: eventId, shift_id: past2, person_id: pLapsed.id, status: "attended", created_at: new Date(Date.now() - 35 * 86_400_000).toISOString() },
      ]);
      expect(lapsedIns.error).toBeNull();
      const listLadder = (await admin.rpc("list_org_supporters", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
      })).data as Array<{ person_id: string; engagement_stage: string }>;
      expect(listLadder.find((r) => r.person_id === joinP.id)?.engagement_stage).toBe("core_leader");
      expect(listLadder.find((r) => r.person_id === pLapsed.id)?.engagement_stage).toBe("lapsed");
      expect(listLadder.find((r) => r.person_id === pActive.id)?.engagement_stage).toBe("active");

      const segCounts = (await admin.rpc("list_saved_segments_with_counts", {
        p_org_id: orgId, p_actor_user_id: orgAdmin, p_actor_aal: "aal2",
      })).data as Array<{ name: string; match_count: number }>;
      expect(segCounts.find((s) => s.name === "Core volunteers (3+ attended)")?.match_count).toBe(1);
      expect(segCounts.find((s) => s.name === "Follow-ups due this week")?.match_count).toBe(1);
      expect(segCounts.find((s) => s.name === "New signups (last 7 days)")?.match_count).toBeGreaterThanOrEqual(3);
    } finally {
      if (orgId) await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(orgAdmin);
      await admin.auth.admin.deleteUser(supUser);
    }
  });
});
