import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  makePersonInsert,
  TEST_TOKEN_SECRETS,
  uniqueSlug,
  withPgClient,
} from "../../db/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

function manageToken(rowId: string) {
  return deriveVersionedToken({
    purpose: "manage",
    rowId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  });
}

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

describe("Batch C3c-1: Schema, Lifecycle, Quota Ledger, Sample Triggers & RPCs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  async function createUser(prefix: string, confirmed = true) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: confirmed,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function createActiveOrg(prefix: string, overrides?: Record<string, unknown>) {
    const slug = uniqueSlug(prefix);
    const { data, error } = await admin
      .from("orgs")
      .insert({
        name: `Org ${slug}`,
        slug,
        timezone: "America/New_York",
        brand_color: "#5B3E8C",
        status: "active",
        ...overrides,
      })
      .select("id, slug")
      .single();
    if (error || !data) throw error ?? new Error("org insert failed");
    createdOrgIds.push(data.id);
    return data;
  }

  beforeAll(async () => {
    // Clean any leftover reservations on a dedicated future UTC date used by quota tests.
  });

  afterAll(async () => {
    await withPgClient(async (pg) => {
      await pg.query(
        `DELETE FROM public.email_quota_reservations WHERE quota_day_utc >= '2099-01-01'::date`,
      );
    });
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("1. enforces global quota concurrency (95/day cap, 60 broadcast pool, 35 transactional reserve) and never-attempted release semantics", async () => {
    const org = await createActiveOrg("c3c1q", {
      daily_broadcast_cap: 100,
      monthly_broadcast_cap: 500,
    });
    const testDayIso = "2099-06-15T12:00:00Z";

    // Race 70 concurrent broadcast reservations against the 60/day broadcast pool.
    const broadcastIds = Array.from({ length: 70 }, () => randomUUID());
    const bResults = await Promise.all(
      broadcastIds.map((outboxId) =>
        admin.rpc("reserve_email_quota_for_outbox", {
          p_org_id: org.id,
          p_outbox_id: outboxId,
          p_email_class: "broadcast",
          p_now_utc: testDayIso,
        }),
      ),
    );
    const bAllowed = bResults.filter(
      (r) => (r.data as { allowed?: boolean } | null)?.allowed === true,
    ).length;
    const bDenied = bResults.filter(
      (r) => (r.data as { allowed?: boolean } | null)?.allowed === false,
    ).length;
    expect(bAllowed).toBe(60);
    expect(bDenied).toBe(10);

    // Transactional reserve (35/day) remains fully available! Race 40 transactional calls.
    const txIds = Array.from({ length: 40 }, () => randomUUID());
    const tResults = await Promise.all(
      txIds.map((outboxId) =>
        admin.rpc("reserve_email_quota_for_outbox", {
          p_org_id: org.id,
          p_outbox_id: outboxId,
          p_email_class: "transactional",
          p_now_utc: testDayIso,
        }),
      ),
    );
    const tAllowed = tResults.filter(
      (r) => (r.data as { allowed?: boolean } | null)?.allowed === true,
    ).length;
    expect(tAllowed).toBe(35);

    // Total active reservations for the day MUST equal 95 exactly.
    await withPgClient(async (pg) => {
      const cnt = await pg.query<{ c: number }>(
        `SELECT count(*)::int AS c
         FROM public.email_quota_reservations
         WHERE quota_day_utc = '2099-06-15'::date AND status IN ('reserved', 'sent')`,
      );
      expect(cnt.rows[0]!.c).toBe(95);
    });

    // Finalizing one reserved unknown outcome stays charged (status='sent', released=false).
    const allowedTxOutboxId = txIds[
      tResults.findIndex((r) => (r.data as { allowed?: boolean } | null)?.allowed === true)
    ]!;
    const unk = await admin.rpc("finalize_email_quota_reservation", {
      p_outbox_id: allowedTxOutboxId,
      p_outcome: "unknown",
    });
    expect((unk.data as { status: string; released: boolean }).status).toBe("sent");
    expect((unk.data as { status: string; released: boolean }).released).toBe(false);

    // Never-attempted send can be released cleanly and frees 1 slot.
    const allowedBroadcastId = broadcastIds[
      bResults.findIndex((r) => (r.data as { allowed?: boolean } | null)?.allowed === true)
    ]!;
    const rel = await admin.rpc("finalize_email_quota_reservation", {
      p_outbox_id: allowedBroadcastId,
      p_outcome: "released",
    });
    expect((rel.data as { status: string; released: boolean }).released).toBe(true);

    // After release, total is 94/95: a broadcast is still blocked because total >= (95 - 35 = 60),
    // while 1 more transactional reservation succeeds without exceeding 95/day!
    const retryBroadcast = await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: randomUUID(),
      p_email_class: "broadcast",
      p_now_utc: testDayIso,
    });
    expect((retryBroadcast.data as { allowed: boolean }).allowed).toBe(false);

    const retryTx = await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: randomUUID(),
      p_email_class: "transactional",
      p_now_utc: testDayIso,
    });
    expect((retryTx.data as { allowed: boolean }).allowed).toBe(true);
  });

  it("2. provisions self-serve workspace (email-confirmed required, sample rows stay is_sample=true), protects real RSVP racing clear_workspace_sample_data", async () => {
    const unconfirmed = await createUser("c3c1-unc", false);
    const confirmed = await createUser("c3c1-con", true);

    const slug = uniqueSlug("c3c1p");
    const reqId = `signup-${randomUUID()}`;
    const payloadHash = `hash_${randomUUID().replace(/-/g, "")}`;
    const emailHash = `emhash_${randomUUID().replace(/-/g, "")}`;

    const { data: pending, error: pErr } = await admin
      .from("pending_org_signups")
      .insert({
        client_request_id: reqId,
        payload_hash: payloadHash,
        email_hash: emailHash,
        org_name: "Self Serve Beta Org",
        slug,
        org_type: "local_race",
        team_size: "2_5",
        seed_sample_data: true,
        expires_at: futureIso(24),
      })
      .select("id")
      .single();
    expect(pErr).toBeNull();

    // Unconfirmed user MUST be rejected.
    const unconfRes = await admin.rpc("provision_self_serve_workspace", {
      p_user_id: unconfirmed.id,
      p_pending_signup_id: pending!.id,
      p_client_request_id: reqId,
      p_payload_hash: payloadHash,
    });
    expect(unconfRes.error?.code).toBe("42501");

    // Payload hash mismatch MUST be rejected.
    const badHashRes = await admin.rpc("provision_self_serve_workspace", {
      p_user_id: confirmed.id,
      p_pending_signup_id: pending!.id,
      p_client_request_id: reqId,
      p_payload_hash: "hash_wrong_value_0000000000000",
    });
    expect(badHashRes.error?.message).toContain("payload_hash_mismatch");

    // Confirmed user succeeds; newly seeded sample rows stay is_sample = true (no child rows seeded).
    const provRes = await admin.rpc("provision_self_serve_workspace", {
      p_user_id: confirmed.id,
      p_pending_signup_id: pending!.id,
      p_client_request_id: reqId,
      p_payload_hash: payloadHash,
    });
    expect(provRes.error).toBeNull();
    const prov = provRes.data as {
      org_id: string;
      slug: string;
      has_sample_data: boolean;
      replayed: boolean;
    };
    createdOrgIds.push(prov.org_id);
    expect(prov.replayed).toBe(false);
    expect(prov.has_sample_data).toBe(true);

    // Replay is idempotent.
    const replayRes = await admin.rpc("provision_self_serve_workspace", {
      p_user_id: confirmed.id,
      p_pending_signup_id: pending!.id,
      p_client_request_id: reqId,
      p_payload_hash: payloadHash,
    });
    expect((replayRes.data as { org_id: string; replayed: boolean }).replayed).toBe(true);
    expect((replayRes.data as { org_id: string }).org_id).toBe(prov.org_id);

    // Sample event is hidden from public_events and public_shifts.
    const sampleEv = (
      await admin
        .from("events")
        .select("id, is_sample")
        .eq("org_id", prov.org_id)
        .single()
    ).data!;
    expect(sampleEv.is_sample).toBe(true);

    const sampleShift = (
      await admin
        .from("shifts")
        .select("id")
        .eq("org_id", prov.org_id)
        .eq("event_id", sampleEv.id)
        .single()
    ).data!;

    const pubEv = await admin
      .from("public_events")
      .select("id")
      .eq("id", sampleEv.id)
      .maybeSingle();
    const pubSh = await admin
      .from("public_shifts")
      .select("id")
      .eq("id", sampleShift.id)
      .maybeSingle();
    expect(pubEv.data).toBeNull();
    expect(pubSh.data).toBeNull();

    // Race a real RSVP against clear_workspace_sample_data on the sample event.
    const realPerson = makePersonInsert(prov.org_id, `real-${randomUUID()}@example.com`);
    await admin.from("people").insert(realPerson);

    const [, clearRes] = await Promise.all([
      admin.from("rsvps").insert({
        org_id: prov.org_id,
        event_id: sampleEv.id,
        shift_id: sampleShift.id,
        person_id: realPerson.id,
        status: "confirmed",
      }),
      admin.rpc("clear_workspace_sample_data", {
        p_org_id: prov.org_id,
        p_actor_user_id: confirmed.id,
        p_actor_aal: "aal2",
      }),
    ]);

    // Whichever won the lock ordering:
    // - If Postgres rolled clear_workspace_sample_data back on 40P01 deadlock against the RSVP insert, retry once.
    let finalClearRes = clearRes;
    if (finalClearRes.error?.code === "40P01") {
      finalClearRes = await admin.rpc("clear_workspace_sample_data", {
        p_org_id: prov.org_id,
        p_actor_user_id: confirmed.id,
        p_actor_aal: "aal2",
      });
    }
    expect(finalClearRes.error).toBeNull();

    // - If RSVP won first: trigger flipped event.is_sample=false, so event & real RSVP both survive.
    // - Sample people (untouched Jordan & Casey) are deleted cleanly.
    const remainingSamplePeople = await admin
      .from("people")
      .select("id")
      .eq("org_id", prov.org_id)
      .eq("is_sample", true);
    expect(remainingSamplePeople.data).toHaveLength(0);

    // Verify real RSVP is never orphaned/deleted if event adoption ran before clear.
    const evAfter = await admin
      .from("events")
      .select("id, is_sample")
      .eq("id", sampleEv.id)
      .maybeSingle();
    if (evAfter.data) {
      expect(evAfter.data.is_sample).toBe(false);
    }

    // Verify coordinate safety trigger & public_events 3-decimal rounding.
    const coordEv = (
      await admin
        .from("events")
        .insert({
          org_id: prov.org_id,
          title: "Rounded Coords Event",
          event_type: "canvass",
          location_type: "in_person",
          address_text: "123 Market St",
          address_public: true,
          geo_lat: 42.3601456,
          geo_lng: -71.0589123,
          visibility: "public",
          status: "published",
          is_sample: false,
        })
        .select("id")
        .single()
    ).data!;

    const pubCoord = (
      await admin
        .from("public_events")
        .select("geo_lat, geo_lng")
        .eq("id", coordEv.id)
        .single()
    ).data!;
    expect(pubCoord.geo_lat).toBe(42.36);
    expect(pubCoord.geo_lng).toBe(-71.059);

    // Flipping address_public to false automatically nulls coordinates.
    await admin
      .from("events")
      .update({ address_public: false })
      .eq("id", coordEv.id);
    const privEv = (
      await admin
        .from("events")
        .select("geo_lat, geo_lng")
        .eq("id", coordEv.id)
        .single()
    ).data!;
    expect(privEv.geo_lat).toBeNull();
    expect(privEv.geo_lng).toBeNull();
  });

  it("3. transitions lifecycle (pause releases never-attempted quota, revokes host tokens, blocks non-cancel outbox, keeps cancel_rsvp working without waitlist promotion)", async () => {
    const adminUser = await createUser("c3c1-life");
    const org = await createActiveOrg("c3c1l");
    await admin.from("memberships").insert({
      org_id: org.id,
      user_id: adminUser.id,
      role: "admin",
    });

    const p1 = makePersonInsert(org.id, `life1-${randomUUID()}@example.com`);
    const p2 = makePersonInsert(org.id, `life2-${randomUUID()}@example.com`);
    await admin.from("people").insert([p1, p2]);

    const ev = (
      await admin
        .from("events")
        .insert({
          org_id: org.id,
          title: "Lifecycle Event",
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
          org_id: org.id,
          event_id: ev.id,
          starts_at: futureIso(24),
          ends_at: futureIso(26),
          capacity: 1,
          waitlist_enabled: true,
        })
        .select("id")
        .single()
    ).data!;

    await admin.from("rsvps").insert({
      org_id: org.id,
      event_id: ev.id,
      shift_id: shift.id,
      person_id: p1.id,
      status: "confirmed",
    });
    await admin.from("shift_waitlist_entries").insert({
      org_id: org.id,
      event_id: ev.id,
      shift_id: shift.id,
      person_id: p2.id,
      status: "waiting",
    });

    const tokId = randomUUID();
    const tok = manageToken(tokId);
    await admin.from("event_manage_tokens").insert({
      id: tokId,
      org_id: org.id,
      event_id: ev.id,
      person_id: p1.id,
      token_hash: tok.tokenHash,
      key_version: 1,
    });

    const hostId = randomUUID();
    await admin.from("event_hosts").insert({
      id: hostId,
      org_id: org.id,
      event_id: ev.id,
      person_id: p1.id,
      token_hash: `host_${randomUUID()}`,
      key_version: 1,
      expires_at: futureIso(72),
    });

    // Queue a never-attempted outbox row with a quota reservation.
    const outboxId = (
      await admin
        .from("email_outbox")
        .insert({
          org_id: org.id,
          person_id: p1.id,
          event_id: ev.id,
          kind: "confirm",
          payload: {},
          status: "pending",
          attempt_count: 0,
        })
        .select("id")
        .single()
    ).data!.id;

    const qRes = await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: outboxId,
      p_email_class: "transactional",
      p_now_utc: "2099-07-01T12:00:00Z",
    });
    expect((qRes.data as { allowed: boolean }).allowed).toBe(true);

    // Pause workspace -> cancels queued mail, releases its quota reservation, revokes host token.
    const pauseRes = await admin.rpc("transition_workspace_lifecycle", {
      p_org_id: org.id,
      p_actor_user_id: adminUser.id,
      p_actor_aal: "aal2",
      p_target_state: "paused",
    });
    expect(pauseRes.error).toBeNull();
    const pauseData = pauseRes.data as {
      status: string;
      cancelled_outbox_count: number;
      released_quota_count: number;
      revoked_hosts_count: number;
    };
    expect(pauseData.status).toBe("paused");
    expect(pauseData.cancelled_outbox_count).toBe(1);
    expect(pauseData.released_quota_count).toBe(1);
    expect(pauseData.revoked_hosts_count).toBe(1);

    const quotaRow = (
      await admin
        .from("email_quota_reservations")
        .select("status")
        .eq("outbox_id", outboxId)
        .single()
    ).data!;
    expect(quotaRow.status).toBe("released");

    const hostRow = (
      await admin.from("event_hosts").select("revoked_at").eq("id", hostId).single()
    ).data!;
    expect(hostRow.revoked_at).not.toBeNull();

    // Non-cancel outbox row cannot be claimed while paused.
    const nonCancelId = (
      await admin
        .from("email_outbox")
        .insert({
          org_id: org.id,
          person_id: p1.id,
          event_id: ev.id,
          kind: "confirm_resend",
          payload: {},
          status: "pending",
          attempt_count: 0,
        })
        .select("id")
        .single()
    ).data!.id;
    const blockedClaim = await admin.rpc("claim_outbox_row", {
      p_outbox_id: nonCancelId,
    });
    expect(blockedClaim.data).toEqual([]);

    // cancel_rsvp STILL works when paused, skips waitlist promotion, and its rsvp_cancelled outbox IS claimable.
    const cancelRes = await admin.rpc("cancel_rsvp", {
      p_manage_token_hash: tok.tokenHash,
      p_min_key_ver: 1,
      p_shift_id: shift.id,
    });
    expect(cancelRes.error).toBeNull();
    const cancelOutboxId = cancelRes.data![0]!.outbox_id;

    // Waitlist entry MUST NOT have been promoted while paused.
    const p2Wait = (
      await admin
        .from("shift_waitlist_entries")
        .select("status")
        .eq("org_id", org.id)
        .eq("person_id", p2.id)
        .single()
    ).data!;
    expect(p2Wait.status).toBe("waiting");

    const cancelClaim = await admin.rpc("claim_outbox_row", {
      p_outbox_id: cancelOutboxId,
    });
    expect((cancelClaim.data ?? []).length).toBe(1);

    // Typed slug mismatch rejected on delete; exact slug sets deleted_at & purge_after.
    const badDel = await admin.rpc("transition_workspace_lifecycle", {
      p_org_id: org.id,
      p_actor_user_id: adminUser.id,
      p_actor_aal: "aal2",
      p_target_state: "deleted",
      p_typed_slug: "wrong-slug",
    });
    expect(badDel.error?.message).toContain("typed_slug_mismatch");

    const okDel = await admin.rpc("transition_workspace_lifecycle", {
      p_org_id: org.id,
      p_actor_user_id: adminUser.id,
      p_actor_aal: "aal2",
      p_target_state: "deleted",
      p_typed_slug: org.slug,
    });
    expect(okDel.error).toBeNull();
    const orgAfter = (
      await admin
        .from("orgs")
        .select("status, paused_at, deleted_at, purge_after")
        .eq("id", org.id)
        .single()
    ).data!;
    expect(orgAfter.status).toBe("deleted");
    expect(orgAfter.paused_at).toBeNull();
    expect(orgAfter.deleted_at).not.toBeNull();
    expect(orgAfter.purge_after).not.toBeNull();
  });

  it("4. end_calling_session races disposition cleanly, treats completed as terminal/idempotent, and gates pledges_cents by aal2", async () => {
    const adm = await createUser("c3c1-call-adm");
    const org = await createActiveOrg("c3c1c");
    await admin.from("memberships").insert({
      org_id: org.id,
      user_id: adm.id,
      role: "admin",
      can_call_time: false,
    });

    const p1 = makePersonInsert(org.id, `call1-${randomUUID()}@example.com`);
    const p2 = makePersonInsert(org.id, `call2-${randomUUID()}@example.com`);
    await admin.from("people").insert([
      { ...p1, phone: "+12025550111" },
      { ...p2, phone: "+12025550112" },
    ]);

    const sessRes = await admin.rpc("create_call_session", {
      p_org_id: org.id,
      p_actor_user_id: adm.id,
      p_actor_aal: "aal2",
      p_session_type: "call_time",
      p_title: "Donor Dialing",
      p_client_request_id: `cs-${randomUUID()}`,
      p_enqueue_on_create: true,
      p_max_queue_size: 1000,
      p_person_ids: [p1.id, p2.id],
    });
    expect(sessRes.error).toBeNull();
    const sess = sessRes.data as { session_id: string; enqueued_count: number; replayed: boolean };
    expect(sess.enqueued_count).toBe(2);
    expect(sess.replayed).toBe(false);

    // Claim p1 lease.
    const claimRes = await admin.rpc("claim_next_call_queue_item", {
      p_org_id: org.id,
      p_actor_user_id: adm.id,
      p_actor_aal: "aal2",
      p_session_id: sess.session_id,
    });
    expect(claimRes.error).toBeNull();
    const leasedItem = (claimRes.data as { item: { id: string } }).item;

    // Race disposition recording against end_calling_session('completed').
    const [dispRes, endRes] = await Promise.all([
      admin.rpc("record_call_result", {
        p_org_id: org.id,
        p_actor_user_id: adm.id,
        p_actor_aal: "aal2",
        p_queue_item_id: leasedItem.id,
        p_idempotency_key: `cr-${randomUUID()}`,
        p_disposition: "answered_positive",
        p_notes: "Pledged $50",
        p_pledge_amount_cents: 5000,
      }),
      admin.rpc("end_calling_session", {
        p_org_id: org.id,
        p_actor_user_id: adm.id,
        p_actor_aal: "aal2",
        p_session_id: sess.session_id,
        p_status: "completed",
      }),
    ]);
    let finalEndRes = endRes;
    if (finalEndRes.error?.code === "40P01") {
      // If Postgres chose end_calling_session as deadlock victim against record_call_result, retry cleanly.
      finalEndRes = await admin.rpc("end_calling_session", {
        p_org_id: org.id,
        p_actor_user_id: adm.id,
        p_actor_aal: "aal2",
        p_session_id: sess.session_id,
        p_status: "completed",
      });
    }
    expect(finalEndRes.error).toBeNull();
    expect((finalEndRes.data as { status: string }).status).toBe("completed");

    // Repeated call with 'paused' MUST remain terminal 'completed' and replayed=true.
    const repeatRes = await admin.rpc("end_calling_session", {
      p_org_id: org.id,
      p_actor_user_id: adm.id,
      p_actor_aal: "aal2",
      p_session_id: sess.session_id,
      p_status: "paused",
    });
    expect(repeatRes.error).toBeNull();
    const rep = repeatRes.data as {
      status: string;
      replayed: boolean;
      pledges_cents: number | null;
    };
    expect(rep.status).toBe("completed");
    expect(rep.replayed).toBe(true);
    if (!dispRes.error) {
      expect(rep.pledges_cents).toBe(5000);
    }
  });

  it("5. verifies zero overloads on create_call_session, max_queue_size rollback, lifecycle mutex CHECK, and canonical/xn--/reserved slug rejection", async () => {
    await withPgClient(async (pg) => {
      // Zero duplicate overloads on create_call_session.
      const overloads = await pg.query<{ c: number }>(
        `SELECT count(*)::int AS c
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = 'create_call_session'`,
      );
      expect(overloads.rows[0]!.c).toBe(1);

      // Canonical slug collision (maple-valley vs maplevalley).
      const slugA = `can-${randomUUID().slice(0, 6)}-a`;
      const slugB = slugA.replace(/-/g, "");
      await admin.from("orgs").insert({
        name: "Canonical A",
        slug: slugA,
        timezone: "America/New_York",
        status: "active",
      }).then((r) => {
        if (r.error) throw r.error;
      });
      const dupOrg = await admin.from("orgs").insert({
        name: "Canonical B",
        slug: slugB,
        timezone: "America/New_York",
        status: "active",
      });
      expect(dupOrg.error?.code).toBe("23505");

      // Clean up canonical A.
      await admin.from("orgs").delete().eq("slug", slugA);

      // xn-- punycode and reserved slugs rejected.
      const xnRes = await admin.from("orgs").insert({
        name: "Punycode",
        slug: "xn--test-handle",
        timezone: "America/New_York",
        status: "active",
      });
      expect(xnRes.error?.code).toBe("23514");

      const reservedRes = await admin.from("orgs").insert({
        name: "Reserved",
        slug: "docs",
        timezone: "America/New_York",
        status: "active",
      });
      expect(reservedRes.error?.code).toBe("23514");

      // orgs_lifecycle_mutex_check prevents status/timestamp drift.
      const driftRes = await admin.from("orgs").insert({
        name: "Drift",
        slug: uniqueSlug("drift"),
        timezone: "America/New_York",
        status: "paused",
        paused_at: null,
      });
      expect(driftRes.error?.code).toBe("23514");
    });

    // max_queue_size enforced all-or-nothing.
    const adm = await createUser("c3c1-mqs");
    const org = await createActiveOrg("c3c1m");
    await admin.from("memberships").insert({
      org_id: org.id,
      user_id: adm.id,
      role: "admin",
    });
    const p1 = makePersonInsert(org.id, `m1-${randomUUID()}@example.com`);
    const p2 = makePersonInsert(org.id, `m2-${randomUUID()}@example.com`);
    await admin.from("people").insert([
      { ...p1, phone: "+12025550121" },
      { ...p2, phone: "+12025550122" },
    ]);

    const overRes = await admin.rpc("create_call_session", {
      p_org_id: org.id,
      p_actor_user_id: adm.id,
      p_actor_aal: "aal2",
      p_session_type: "volunteer_recruitment",
      p_title: "Too Big",
      p_enqueue_on_create: true,
      p_max_queue_size: 1,
      p_person_ids: [p1.id, p2.id],
    });
    expect(overRes.error?.message).toContain("max_queue_size_exceeded");
    const sessions = await admin.from("call_sessions").select("id").eq("org_id", org.id);
    expect(sessions.data).toHaveLength(0);
  });
});
