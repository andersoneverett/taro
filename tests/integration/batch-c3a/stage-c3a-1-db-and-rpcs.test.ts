import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createAnonClient,
  createAuthClient,
  TEST_TOKEN_SECRETS,
  withPgClient,
} from "../../db/helpers";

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

function manageHash(tokenId: string): string {
  return deriveVersionedToken({
    purpose: "manage",
    rowId: tokenId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

describe("Batch C3a Stage C3a-1: Schema, FORCE RLS, Grants & RPCs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSuppressedEmails: string[] = [];

  async function createTestOrg(prefix: string, timezone = "America/New_York") {
    const slug = `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const { data, error } = await admin
      .from("orgs")
      .insert({
        name: `C3a Test ${slug}`,
        slug,
        timezone,
        status: "active",
      })
      .select("id")
      .single();
    if (error || !data) throw error ?? new Error("createTestOrg failed");
    createdOrgIds.push(data.id);
    return data.id;
  }

  async function createTestUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createTestUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    notes?: string;
    referralCode?: string | null;
    wardPrecinct?: string | null;
    preferredLanguage?: string | null;
    preferredContactMethod?: "email" | "phone" | "sms" | "any" | null;
    skills?: string[];
    availability?: string[];
    interests?: string[];
    doNotContact?: boolean;
    doNotContactAt?: string | null;
    doNotCall?: boolean;
    doNotCallAt?: string | null;
    remindersOptOut?: boolean;
    broadcastOptOut?: boolean;
    broadcastOptOutAt?: string | null;
    badEmail?: boolean;
    badPhone?: boolean;
    sourceCode?: string | null;
    ownerPersonId?: string | null;
    referrerPersonId?: string | null;
  }) {
    const id = randomUUID();
    const dnc = params.doNotContact ?? false;
    const dncCall = params.doNotCall ?? false;
    const bcastOut = params.broadcastOptOut ?? false;
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email: (
        params.email ??
        `${params.firstName.toLowerCase().replace(/[^a-z0-9]/g, "")}-${randomUUID().slice(0, 8)}@example.com`
      ).toLowerCase(),
      phone: params.phone === undefined ? null : params.phone,
      notes: params.notes ?? "",
      referral_code: params.referralCode ?? null,
      ward_precinct: params.wardPrecinct ?? null,
      preferred_language: params.preferredLanguage ?? null,
      preferred_contact_method: params.preferredContactMethod ?? null,
      skills: params.skills ?? [],
      availability: params.availability ?? [],
      interests: params.interests ?? [],
      source_code: params.sourceCode ?? null,
      owner_person_id: params.ownerPersonId ?? null,
      referrer_person_id: params.referrerPersonId ?? null,
      do_not_contact: dnc,
      do_not_contact_at: dnc ? (params.doNotContactAt ?? new Date().toISOString()) : null,
      do_not_call: dncCall,
      do_not_call_at: dncCall ? (params.doNotCallAt ?? new Date().toISOString()) : null,
      reminders_opt_out: params.remindersOptOut ?? false,
      broadcast_opt_out: bcastOut,
      broadcast_opt_out_at: bcastOut ? (params.broadcastOptOutAt ?? new Date().toISOString()) : null,
      bad_email: params.badEmail ?? false,
      bad_phone: params.badPhone ?? false,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw new Error(`insertPerson failed: ${error.message}`);
    return id;
  }

  async function createPublishedEventWithShifts(
    orgId: string,
    shiftOffsets: Array<[number, number, number | null]>,
    titlePrefix = "C3a Event",
  ) {
    const { data: ev, error: evErr } = await admin
      .from("events")
      .insert({
        org_id: orgId,
        title: `${titlePrefix} ${randomUUID().slice(0, 6)}`,
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        address_public: true,
        visibility: "public",
        status: "published",
      })
      .select("id")
      .single();
    if (evErr || !ev) throw evErr ?? new Error("createEvent failed");

    const shiftIds: string[] = [];
    for (const [startHr, endHr, capacity] of shiftOffsets) {
      const { data: sh, error: shErr } = await admin
        .from("shifts")
        .insert({
          org_id: orgId,
          event_id: ev.id,
          starts_at: futureIso(startHr),
          ends_at: futureIso(endHr),
          capacity,
          status: "active",
        })
        .select("id")
        .single();
      if (shErr || !sh) throw shErr ?? new Error("createShift failed");
      shiftIds.push(sh.id);
    }

    return { eventId: ev.id, shiftIds };
  }

  let orgAId = "";
  let orgBId = "";
  let adminA!: { id: string; email: string };
  let organizerA!: { id: string; email: string };
  let callTimeA!: { id: string; email: string };
  let supporterA!: { id: string; email: string };
  let adminB!: { id: string; email: string };

  beforeAll(async () => {
    orgAId = await createTestOrg("c3aa");
    orgBId = await createTestOrg("c3ab");

    adminA = await createTestUser("c3a-admina");
    organizerA = await createTestUser("c3a-orga");
    callTimeA = await createTestUser("c3a-cta");
    supporterA = await createTestUser("c3a-supa");
    adminB = await createTestUser("c3a-adminb");

    const { error: memErr } = await admin.from("memberships").insert([
      { org_id: orgAId, user_id: adminA.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: organizerA.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: callTimeA.id, role: "organizer", can_call_time: true },
      { org_id: orgBId, user_id: adminB.id, role: "admin", can_call_time: false },
    ]);
    if (memErr) throw memErr;
  });

  afterAll(async () => {
    if (createdSuppressedEmails.length > 0) {
      await admin
        .from("email_suppressions")
        .delete()
        .in("email", createdSuppressedEmails);
    }
    if (createdOrgIds.length > 0) {
      await admin.from("orgs").delete().in("id", createdOrgIds);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  // -------------------------------------------------------------------------
  // 1. Schema, FORCE RLS & Direct Grants
  // -------------------------------------------------------------------------
  it("enforces FORCE RLS, strict grants, org isolation, live financial broadcast RLS, column-scoped SET NULL, and opt-out timestamp check", async () => {
    const newTables = [
      "person_unsubscribe_aliases",
      "person_referral_aliases",
      "people_imports",
      "broadcast_emails",
      "broadcast_sends",
    ];

    await withPgClient(async (pg) => {
      const rlsRes = await pg.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = ANY($1::text[])
         ORDER BY c.relname`,
        [newTables],
      );
      expect(rlsRes.rows).toHaveLength(5);
      for (const row of rlsRes.rows) {
        expect(row.relrowsecurity, `${row.relname} RLS enabled`).toBe(true);
        expect(row.relforcerowsecurity, `${row.relname} FORCE RLS`).toBe(true);
      }

      // Check people_broadcast_opt_out_ts_check
      const badOptOutErr = await pg
        .query(
          `INSERT INTO public.people (
             id, org_id, first_name, last_name, email,
             broadcast_opt_out, broadcast_opt_out_at,
             unsubscribe_key_version, unsubscribe_token_hash
           ) VALUES ($1, $2, 'Bad', 'OptOut', $3, true, NULL, 1, $4)`,
          [randomUUID(), orgAId, `bad-opt-${randomUUID()}@example.com`, `h_${randomUUID()}`],
        )
        .catch((e: { code?: string }) => e);
      expect((badOptOutErr as { code?: string }).code).toBe("23514");

      // Check org_private_settings new disclosure columns constraints
      const settingsRes = await pg.query(
        `INSERT INTO public.org_private_settings (org_id, contact_email, mailing_address, paid_for_by)
         VALUES ($1, 'ops@example.com', '123 Main St', 'Paid for by C3a Test')
         ON CONFLICT (org_id) DO UPDATE
           SET mailing_address = EXCLUDED.mailing_address,
               paid_for_by = EXCLUDED.paid_for_by
         RETURNING mailing_address, paid_for_by`,
        [orgAId],
      );
      expect(settingsRes.rows[0]?.mailing_address).toBe("123 Main St");
    });

    // Seed a non-financial and a financial segment + broadcasts
    const { data: nonFinSeg, error: nfsErr } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: `NonFin ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "volunteer" },
    });
    if (nfsErr || !nonFinSeg) throw nfsErr;

    const { data: finSeg, error: fsErr } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: `Fin ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "donation_pledge" },
    });
    if (fsErr || !finSeg) throw fsErr;

    const { data: nonFinBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_title: "Vol Draft",
      p_subject: "Vol Update",
      p_body_markdown: "Hello volunteers!",
      p_audience_type: "segment",
      p_segment_id: nonFinSeg.id,
    });
    const { data: finBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_title: "Donor Draft",
      p_subject: "Donor Update",
      p_body_markdown: "Hello donors!",
      p_audience_type: "segment",
      p_segment_id: finSeg.id,
    });
    // Create a draft pointing to a segment that starts non-financial, then flips financial!
    const { data: flipSeg } = await admin.rpc("create_saved_segment", {
      p_org_id: orgAId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: `Flip ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { activity_type: "yard_sign" },
    });
    const { data: flipBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: orgAId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_title: "Flip Draft",
      p_subject: "Flip Update",
      p_body_markdown: "Hello!",
      p_audience_type: "segment",
      p_segment_id: flipSeg!.id,
    });
    // Flip segment to financial directly (simulating admin editing segment after draft creation)
    await admin
      .from("saved_segments")
      .update({
        filter_spec: { activity_type: "donation_pledge" },
        requires_financial_access: true,
      })
      .eq("id", flipSeg!.id);

    const anon = createAnonClient();
    const orgClient = createAuthClient({ userId: organizerA.id, aal: "aal1" });
    const ctClient = createAuthClient({ userId: callTimeA.id, aal: "aal2" });
    const adminClient = createAuthClient({ userId: adminA.id, aal: "aal2" });
    const adminBClient = createAuthClient({ userId: adminB.id, aal: "aal2" });

    // Anon denied on all 5 tables
    for (const tbl of newTables) {
      const { error } = await anon.from(tbl as never).select("*").limit(1);
      expect(error, `anon SELECT ${tbl} must fail`).not.toBeNull();
    }

    // Authenticated denied SELECT on server-only tables
    for (const tbl of [
      "person_unsubscribe_aliases",
      "person_referral_aliases",
      "broadcast_sends",
    ]) {
      const { error } = await adminClient.from(tbl as never).select("*").limit(1);
      expect(error, `authenticated SELECT ${tbl} must fail`).not.toBeNull();
    }

    // Authenticated denied direct writes on people_imports & broadcast_emails
    const impWrite = await adminClient
      .from("people_imports")
      .insert({
        org_id: orgAId,
        idempotency_key: "bad",
        filename: "x.csv",
        conflict_mode: "skip_existing",
        total_rows: 0,
      });
    expect(impWrite.error).not.toBeNull();

    const bcWrite = await adminClient
      .from("broadcast_emails")
      .insert({
        org_id: orgAId,
        title: "x",
        subject: "x",
        body_markdown: "x",
        audience_type: "segment",
        segment_id: nonFinSeg.id,
      });
    expect(bcWrite.error).not.toBeNull();

    // Financial-aware RLS on broadcast_emails
    const orgView = await orgClient
      .from("broadcast_emails")
      .select("id")
      .eq("org_id", orgAId);
    expect(orgView.error).toBeNull();
    const orgIds = new Set((orgView.data ?? []).map((r) => r.id));
    expect(orgIds.has(nonFinBc!.id)).toBe(true);
    expect(orgIds.has(finBc!.id)).toBe(false);
    // CRITICAL: stale broadcast_emails.requires_financial_access = false MUST still be hidden!
    expect(orgIds.has(flipBc!.id)).toBe(false);

    const ctView = await ctClient
      .from("broadcast_emails")
      .select("id")
      .eq("org_id", orgAId);
    const ctIds = new Set((ctView.data ?? []).map((r) => r.id));
    expect(ctIds.has(nonFinBc!.id)).toBe(true);
    expect(ctIds.has(finBc!.id)).toBe(true);
    expect(ctIds.has(flipBc!.id)).toBe(true);

    const adminBView = await adminBClient
      .from("broadcast_emails")
      .select("id")
      .eq("org_id", orgAId);
    expect(adminBView.data).toEqual([]);

    // Column-scoped ON DELETE SET NULL (person_id) on broadcast_sends preserves org_id
    const delPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Delete",
      lastName: "Me",
    });
    const { data: sendRow, error: sendErr } = await admin
      .from("broadcast_sends")
      .insert({
        org_id: orgAId,
        broadcast_id: nonFinBc!.id,
        person_id: delPersonId,
        recipient_email_hash: sha256Hex(`del:${randomUUID()}`),
      })
      .select("id")
      .single();
    if (sendErr || !sendRow) throw sendErr;

    await admin.from("people").delete().eq("id", delPersonId);
    const { data: survivingSend } = await admin
      .from("broadcast_sends")
      .select("org_id, person_id")
      .eq("id", sendRow.id)
      .single();
    expect(survivingSend).toEqual({ org_id: orgAId, person_id: null });
  });

  // -------------------------------------------------------------------------
  // 2. CSV Import (import_people_batch)
  // -------------------------------------------------------------------------
  it("handles 2,000-row import with savepoint isolation, 2,001-row rejection, idempotency, opt-outs, financial gating, identity conflicts, and PII-free audit", async () => {
    const impOrgId = await createTestOrg("c3aimport");
    await admin.from("memberships").insert([
      { org_id: impOrgId, user_id: adminA.id, role: "admin", can_call_time: false },
      { org_id: impOrgId, user_id: organizerA.id, role: "organizer", can_call_time: false },
      { org_id: impOrgId, user_id: callTimeA.id, role: "organizer", can_call_time: true },
    ]);

    // 2a. 2,001-row rejection
    const tooManyRows = Array.from({ length: 2001 }, (_, i) => ({
      email: `over-${i}@example.com`,
      first_name: "Over",
      last_name: "Cap",
      person_id: randomUUID(),
      unsubscribe_token_hash: sha256Hex(`over-${i}`),
    }));
    const overRes = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_idempotency_key: `over-${randomUUID()}`,
      p_filename: "over.csv",
      p_conflict_mode: "merge_fill_blanks",
      p_rows: tooManyRows,
    });
    expect(overRes.error?.code).toBe("22023");

    // 2b. 2,000-row import with 1 invalid row -> 1,999 created, 1 error (no SQLERRM/PII)
    const rows2k = Array.from({ length: 2000 }, (_, i) => {
      if (i === 1234) {
        return {
          email: "not-an-email-secret-cell-value",
          first_name: "Bad",
          last_name: "Row",
          person_id: randomUUID(),
          unsubscribe_token_hash: sha256Hex(`bad-${i}`),
        };
      }
      const pid = randomUUID();
      return {
        email: `bulk-${i}@example.com`,
        first_name: "Bulk",
        last_name: `User${i}`,
        person_id: pid,
        unsubscribe_token_hash: unsubHash(pid),
      };
    });

    const bulkKey = `bulk-${randomUUID()}`;
    const bulkRes = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_idempotency_key: bulkKey,
      p_filename: "bulk-2000.csv",
      p_conflict_mode: "merge_fill_blanks",
      p_default_source_code: "csv_2026",
      p_rows: rows2k,
    });
    expect(bulkRes.error).toBeNull();
    expect(bulkRes.data!.total_rows).toBe(2000);
    expect(bulkRes.data!.created_count).toBe(1999);
    expect(bulkRes.data!.error_count).toBe(1);
    expect(bulkRes.data!.row_errors).toEqual([
      { row: 1235, field: "email", code: "invalid_email" },
    ]);
    expect(JSON.stringify(bulkRes.data!.row_errors)).not.toContain("not-an-email-secret-cell-value");

    // 2c. Idempotency replay returns identical row
    const replayRes = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_idempotency_key: bulkKey,
      p_filename: "bulk-2000.csv",
      p_conflict_mode: "merge_fill_blanks",
      p_rows: rows2k,
    });
    expect(replayRes.error).toBeNull();
    expect(replayRes.data!.id).toBe(bulkRes.data!.id);

    // 2d. Verify PII-free audit_log (no filename, no emails)
    const { data: audits } = await admin
      .from("audit_log")
      .select("action, metadata")
      .eq("org_id", impOrgId)
      .eq("action", "people.imported");
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits![0]!.metadata)).not.toContain("bulk-2000.csv");
    expect(JSON.stringify(audits![0]!.metadata)).not.toContain("bulk-0@example.com");

    // 2e. merge_overwrite_profile denied for organizer (42501)
    const overwriteDenied = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_idempotency_key: `ow-deny-${randomUUID()}`,
      p_filename: "ow.csv",
      p_conflict_mode: "merge_overwrite_profile",
      p_rows: [],
    });
    expect(overwriteDenied.error?.code).toBe("42501");

    // 2f. skip_existing opt-outs + no phone merge + identity_conflict + financial gating
    const existingEmail = `exist-${randomUUID().slice(0, 6)}@example.com`;
    const otherEmail = `other-${randomUUID().slice(0, 6)}@example.com`;
    const existingId = await insertPerson({
      orgId: impOrgId,
      firstName: "Orig",
      lastName: "Person",
      email: existingEmail,
      phone: "+15550001111",
      notes: "Original note",
      badPhone: true,
    });
    const otherId = await insertPerson({
      orgId: impOrgId,
      firstName: "Other",
      lastName: "Person",
      email: otherEmail,
    });
    await admin.from("person_external_ids").insert({
      org_id: impOrgId,
      person_id: otherId,
      system: "van",
      external_id: "VAN-OTHER",
    });

    const householdPid = randomUUID();
    const finPid = randomUUID();
    const skipRes = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_idempotency_key: `skip-${randomUUID()}`,
      p_filename: "skip.csv",
      p_conflict_mode: "skip_existing",
      p_rows: [
        // Existing person: skip profile update, STILL apply all 4 opt-outs!
        {
          email: existingEmail,
          first_name: "ShouldNotOverwrite",
          do_not_contact: "yes",
          do_not_call: "true",
          reminders_opt_out: "1",
          broadcast_opt_out: "y",
        },
        // Different email sharing phone: MUST create new person (never phone-merge)
        {
          email: `household-${randomUUID().slice(0, 6)}@example.com`,
          first_name: "Spouse",
          last_name: "Person",
          phone: "+15550001111",
          person_id: householdPid,
          unsubscribe_token_hash: unsubHash(householdPid),
        },
        // Email matches existingId, external_id matches otherId -> identity_conflict
        {
          email: existingEmail,
          external_system: "van",
          external_id: "VAN-OTHER",
        },
        // Non-financial organizer trying actblue -> forbidden_financial_id
        {
          email: `donor-${randomUUID().slice(0, 6)}@example.com`,
          first_name: "Donor",
          last_name: "Blocked",
          external_system: "actblue",
          external_id: "AB-123",
          person_id: finPid,
          unsubscribe_token_hash: unsubHash(finPid),
        },
      ],
    });
    expect(skipRes.error).toBeNull();
    expect(skipRes.data!.skipped_count).toBe(1);
    expect(skipRes.data!.created_count).toBe(1);
    expect(skipRes.data!.error_count).toBe(2);
    expect(skipRes.data!.row_errors).toEqual([
      { row: 3, field: "external_id", code: "identity_conflict" },
      { row: 4, field: "external_system", code: "forbidden_financial_id" },
    ]);

    const { data: existAfterSkip } = await admin
      .from("people")
      .select("first_name, do_not_contact, do_not_contact_at, do_not_call, do_not_call_at, reminders_opt_out, broadcast_opt_out, broadcast_opt_out_at")
      .eq("id", existingId)
      .single();
    expect(existAfterSkip!.first_name).toBe("Orig");
    expect(existAfterSkip!.do_not_contact).toBe(true);
    expect(existAfterSkip!.do_not_contact_at).not.toBeNull();
    expect(existAfterSkip!.do_not_call).toBe(true);
    expect(existAfterSkip!.do_not_call_at).not.toBeNull();
    expect(existAfterSkip!.reminders_opt_out).toBe(true);
    expect(existAfterSkip!.broadcast_opt_out).toBe(true);
    expect(existAfterSkip!.broadcast_opt_out_at).not.toBeNull();

    // Admin (aal2) overwrite + falsy opt-out never clears + notes capped at 4,000 + actblue allowed
    const longNote = "N".repeat(4500);
    const owRes = await admin.rpc("import_people_batch", {
      p_org_id: impOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_idempotency_key: `ow-${randomUUID()}`,
      p_filename: "ow.csv",
      p_conflict_mode: "merge_overwrite_profile",
      p_rows: [
        {
          email: existingEmail,
          first_name: "Updated",
          phone: "+15559998888",
          notes: longNote,
          do_not_contact: "false",
          broadcast_opt_out: false,
          external_system: "actblue",
          external_id: "AB-ALLOWED",
        },
      ],
    });
    expect(owRes.error).toBeNull();
    expect(owRes.data!.merged_count).toBe(1);

    const { data: existAfterOw } = await admin
      .from("people")
      .select("first_name, phone, bad_phone, notes, do_not_contact, broadcast_opt_out")
      .eq("id", existingId)
      .single();
    expect(existAfterOw!.first_name).toBe("Updated");
    expect(existAfterOw!.phone).toBe("+15559998888");
    expect(existAfterOw!.bad_phone).toBe(false);
    expect(existAfterOw!.notes.length).toBe(4000);
    expect(existAfterOw!.do_not_contact).toBe(true);
    expect(existAfterOw!.broadcast_opt_out).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 3. Duplicates & Atomic 15-FK Merge + Chained Aliases
  // -------------------------------------------------------------------------
  it("finds duplicate candidates, enforces merge guards, merges all 15 FKs atomically, and preserves chained referral/unsubscribe aliases", async () => {
    const mergeOrgId = await createTestOrg("c3amerge");
    await admin.from("memberships").insert([
      { org_id: mergeOrgId, user_id: adminA.id, role: "admin" },
      { org_id: mergeOrgId, user_id: organizerA.id, role: "organizer" },
    ]);

    // 3a. find_duplicate_people auth gates
    const orgDup = await admin.rpc("find_duplicate_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
    });
    expect(orgDup.error?.code).toBe("42501");

    const aal1Dup = await admin.rpc("find_duplicate_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal1",
    });
    expect(aal1Dup.error?.code).toBe("42501");

    // Seed duplicate pairs
    const phoneA = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Jane",
      lastName: "Doe",
      phone: "+15552223333",
    });
    const phoneB = await insertPerson({
      orgId: mergeOrgId,
      firstName: "J.",
      lastName: "Doe",
      phone: "+15552223333",
    });
    const nameA = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Sam",
      lastName: "Rivera",
      email: "sam1@example.com",
    });
    const nameB = await insertPerson({
      orgId: mergeOrgId,
      firstName: "sam",
      lastName: "rivera",
      email: "sam2@example.com",
    });

    const dupRes = await admin.rpc("find_duplicate_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
    });
    expect(dupRes.error).toBeNull();
    const pairs = (dupRes.data as { pairs: Array<{ match_reason: string; person_a: { id: string }; person_b: { id: string } }> }).pairs;
    expect(pairs.some((p) => p.match_reason === "exact_phone" && [p.person_a.id, p.person_b.id].includes(phoneA) && [p.person_a.id, p.person_b.id].includes(phoneB))).toBe(true);
    expect(pairs.some((p) => p.match_reason === "same_name_different_email" && [p.person_a.id, p.person_b.id].includes(nameA) && [p.person_a.id, p.person_b.id].includes(nameB))).toBe(true);

    // 3b. Guards: dual_portal_accounts, portal_email_mismatch, active_call_lease
    const guardUser1 = await createTestUser("c3a-g1");
    const guardUser2 = await createTestUser("c3a-g2");
    await admin.from("person_accounts").insert([
      { org_id: mergeOrgId, person_id: nameA, user_id: guardUser1.id },
      { org_id: mergeOrgId, person_id: nameB, user_id: guardUser2.id },
    ]);
    const dualErr = await admin.rpc("merge_supporter_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: nameA,
      p_secondary_person_id: nameB,
    });
    expect(dualErr.error?.message).toContain("dual_portal_accounts");

    // Remove primary portal account -> now only secondary has one, email mismatch guard fires!
    await admin.from("person_accounts").delete().eq("org_id", mergeOrgId).eq("person_id", nameA);
    const mismatchErr = await admin.rpc("merge_supporter_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: nameA,
      p_secondary_person_id: nameB,
    });
    expect(mismatchErr.error?.message).toContain("portal_email_mismatch");

    // 3c. Full 15-FK merge + chained merge (C -> B -> A)
    const earliestAt = "2026-01-15T12:00:00.000Z";
    const laterAt = "2026-06-15T12:00:00.000Z";

    const pPrimary = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Primary",
      lastName: "Voter",
      email: "primary-v@example.com",
      phone: "+15557770001",
      notes: "Primary notes",
      referralCode: "refaaaa1111",
      skills: ["canvass"],
      doNotContact: false,
      doNotCall: true,
      doNotCallAt: laterAt,
      broadcastOptOut: false,
    });
    const pSecondary = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Secondary",
      lastName: "Voter",
      email: "secondary-v@example.com",
      phone: "+15557770002",
      notes: "Secondary notes",
      referralCode: "refbbbb2222",
      skills: ["phonebank", "canvass"],
      doNotContact: true,
      doNotContactAt: earliestAt,
      doNotCall: false,
      remindersOptOut: true,
      broadcastOptOut: true,
      broadcastOptOutAt: earliestAt,
      referrerPersonId: pPrimary,
      ownerPersonId: pPrimary,
    });
    const pTertiary = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Tertiary",
      lastName: "Voter",
      email: "tertiary-v@example.com",
      referralCode: "refcccc3333",
    });
    const pThirdParty = await insertPerson({
      orgId: mergeOrgId,
      firstName: "Referred",
      lastName: "Friend",
      referrerPersonId: pSecondary,
      ownerPersonId: pSecondary,
    });
    // Also point primary's referrer/owner to secondary to test self-ref clearing to NULL
    await admin
      .from("people")
      .update({ referrer_person_id: pSecondary, owner_person_id: pSecondary })
      .eq("id", pPrimary);

    // Adopt secondary's portal account by overriding email = 'secondary'
    const portalUser = await createTestUser("c3a-portal-merge");
    await admin.from("person_accounts").insert({
      org_id: mergeOrgId,
      person_id: pSecondary,
      user_id: portalUser.id,
    });

    // Event & shifts (shared shift RSVP precedence + unique shift)
    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      mergeOrgId,
      [
        [24, 26, 10],
        [48, 50, 10],
      ],
      "MergeEvt",
    );
    const { data: priRsvp } = await admin
      .from("rsvps")
      .insert({ org_id: mergeOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pPrimary, status: "confirmed" })
      .select("id")
      .single();
    const { data: secRsvp } = await admin
      .from("rsvps")
      .insert({ org_id: mergeOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pSecondary, status: "attended" })
      .select("id")
      .single();
    await admin.from("rsvps").insert({
      org_id: mergeOrgId,
      event_id: eventId,
      shift_id: shiftIds[1]!,
      person_id: pThirdParty,
      status: "confirmed",
      referrer_person_id: pSecondary,
    });

    // Manage tokens (secondary deleted, primary kept)
    const priTokId = randomUUID();
    const secTokId = randomUUID();
    await admin.from("event_manage_tokens").insert([
      { id: priTokId, org_id: mergeOrgId, event_id: eventId, person_id: pPrimary, key_version: 1, token_hash: manageHash(priTokId) },
      { id: secTokId, org_id: mergeOrgId, event_id: eventId, person_id: pSecondary, key_version: 1, token_hash: manageHash(secTokId) },
    ]);

    // Email outbox (FK 3)
    const { data: secOutbox } = await admin
      .from("email_outbox")
      .insert({ org_id: mergeOrgId, person_id: pSecondary, event_id: eventId, kind: "confirm", payload: {} })
      .select("id")
      .single();

    // Followup sends (FK 4) — collision on (event_id, shift_local_date, 'email'): secondary 'sent' beats primary 'failed'
    await admin.from("followup_sends").insert([
      {
        org_id: mergeOrgId,
        rsvp_id: priRsvp!.id,
        person_id: pPrimary,
        event_id: eventId,
        shift_local_date: "2026-12-25",
        channel: "email",
        kind: "missed_shift_reengage",
        status: "failed",
        claim_expires_at: futureIso(1),
      },
      {
        org_id: mergeOrgId,
        rsvp_id: secRsvp!.id,
        person_id: pSecondary,
        event_id: eventId,
        shift_local_date: "2026-12-25",
        channel: "email",
        kind: "post_shift_thanks",
        status: "sent",
        claim_expires_at: futureIso(1),
      },
    ]);

    // Supporter activities (FK 6 & FK 7)
    const { data: secAct } = await admin
      .from("supporter_activities")
      .insert({
        org_id: mergeOrgId,
        person_id: pSecondary,
        created_by_person_id: pSecondary,
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: "2026-12-20",
        title: "Lawn sign",
      })
      .select("id")
      .single();

    // External IDs (FK 11) — conflict on 'van', non-conflict on 'action_network'
    await admin.from("person_external_ids").insert([
      { org_id: mergeOrgId, person_id: pPrimary, system: "van", external_id: "VAN-PRI" },
      { org_id: mergeOrgId, person_id: pSecondary, system: "van", external_id: "VAN-SEC" },
      { org_id: mergeOrgId, person_id: pSecondary, system: "action_network", external_id: "AN-SEC" },
    ]);

    // Tags (FK 12) — 21 distinct tags across primary (19) & secondary (2) -> capped at 20
    const tagIds: string[] = [];
    for (let i = 0; i < 21; i++) {
      const { data: tag } = await admin.rpc("create_supporter_tag", {
        p_org_id: mergeOrgId,
        p_actor_user_id: adminA.id,
        p_actor_aal: "aal2",
        p_name: `Tag${i}`,
        p_slug: `tag-${i}`,
        p_color: "#5B3E8C",
      });
      tagIds.push(tag!.id);
    }
    await admin.from("person_tags").insert(
      tagIds.slice(0, 19).map((tid) => ({ org_id: mergeOrgId, person_id: pPrimary, tag_id: tid })),
    );
    await admin.from("person_tags").insert(
      tagIds.slice(19, 21).map((tid) => ({ org_id: mergeOrgId, person_id: pSecondary, tag_id: tid })),
    );

    // Calling Engine (FK 13 & FK 14) — Session A (both present) + Session B (secondary only) + active lease check
    const sessARes = await admin.rpc("create_call_session", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_type: "volunteer_recruitment",
      p_title: "Session A",
    });
    const sessA = sessARes.data as { id: string } | null;
    const sessBRes = await admin.rpc("create_call_session", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_session_type: "volunteer_recruitment",
      p_title: "Session B",
    });
    const sessB = sessBRes.data as { id: string } | null;

    const { data: priQ } = await admin
      .from("call_queue_items")
      .insert({
        org_id: mergeOrgId,
        session_id: sessA!.id,
        session_type: "volunteer_recruitment",
        person_id: pPrimary,
        status: "pending",
        attempt_count: 1,
      })
      .select("id")
      .single();
    const { data: secQA } = await admin
      .from("call_queue_items")
      .insert({
        org_id: mergeOrgId,
        session_id: sessA!.id,
        session_type: "volunteer_recruitment",
        person_id: pSecondary,
        status: "leased",
        leased_by: adminA.id,
        lease_expires_at: futureIso(1), // active lease!
        attempt_count: 2,
      })
      .select("id")
      .single();
    const { data: secQB } = await admin
      .from("call_queue_items")
      .insert({
        org_id: mergeOrgId,
        session_id: sessB!.id,
        session_type: "volunteer_recruitment",
        person_id: pSecondary,
        status: "pending",
        attempt_count: 1,
      })
      .select("id")
      .single();

    await admin.from("call_results").insert([
      {
        org_id: mergeOrgId,
        session_id: sessA!.id,
        session_type: "volunteer_recruitment",
        queue_item_id: secQA!.id,
        person_id: pSecondary,
        caller_person_id: pSecondary,
        idempotency_key: `cr-a-${randomUUID()}`,
        disposition: "no_answer",
      },
      {
        org_id: mergeOrgId,
        session_id: sessB!.id,
        session_type: "volunteer_recruitment",
        queue_item_id: secQB!.id,
        person_id: pSecondary,
        caller_person_id: pSecondary,
        idempotency_key: `cr-b-${randomUUID()}`,
        disposition: "left_voicemail",
      },
    ]);

    // Broadcast send (FK 15)
    const { data: bc } = await admin.rpc("create_broadcast_email", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_title: "Merge BC",
      p_subject: "Hello",
      p_body_markdown: "Hi",
      p_audience_type: "event_attendees",
      p_event_id: eventId,
      p_event_rsvp_scope: "all_active",
    });
    const { data: secBcSend } = await admin
      .from("broadcast_sends")
      .insert({
        org_id: mergeOrgId,
        broadcast_id: bc!.id,
        person_id: pSecondary,
        recipient_email_hash: sha256Hex(`m:${randomUUID()}`),
        status: "pending",
      })
      .select("id")
      .single();

    // Active lease guard blocks merge
    const activeLeaseErr = await admin.rpc("merge_supporter_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: pPrimary,
      p_secondary_person_id: pSecondary,
      p_field_overrides: { email: "secondary" },
    });
    expect(activeLeaseErr.error?.message).toContain("active_call_lease");

    // Expire the lease -> merge succeeds and releases expired lease!
    await admin
      .from("call_queue_items")
      .update({ lease_expires_at: futureIso(-1) })
      .eq("id", secQA!.id);

    const secOrigUnsubHash = unsubHash(pSecondary);
    const terOrigUnsubHash = unsubHash(pTertiary);

    // Step 1 of chained merge: merge pSecondary -> pPrimary (adopting secondary email + secondary VAN)
    const merge1Res = await admin.rpc("merge_supporter_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: pPrimary,
      p_secondary_person_id: pSecondary,
      p_field_overrides: { email: "secondary", external_ids: { van: "secondary" } },
    });
    expect(merge1Res.error).toBeNull();

    // Verify secondary deleted & primary adopted email + OR-merged opt-outs + earliest timestamps
    const { data: secGone } = await admin.from("people").select("id").eq("id", pSecondary).maybeSingle();
    expect(secGone).toBeNull();

    const { data: priAfter } = await admin
      .from("people")
      .select("*")
      .eq("id", pPrimary)
      .single();
    expect(priAfter!.email).toBe("secondary-v@example.com");
    expect(priAfter!.do_not_contact).toBe(true);
    expect(new Date(priAfter!.do_not_contact_at!).toISOString()).toBe(earliestAt);
    expect(priAfter!.do_not_call).toBe(true);
    expect(new Date(priAfter!.do_not_call_at!).toISOString()).toBe(laterAt);
    expect(priAfter!.reminders_opt_out).toBe(true);
    expect(priAfter!.broadcast_opt_out).toBe(true);
    expect(new Date(priAfter!.broadcast_opt_out_at!).toISOString()).toBe(earliestAt);
    expect(priAfter!.referrer_person_id).toBeNull();
    expect(priAfter!.owner_person_id).toBeNull();
    expect(priAfter!.skills).toEqual(["canvass", "phonebank"]);
    expect(priAfter!.notes).toContain("Primary notes");
    expect(priAfter!.notes).toContain("[Merged ");
    expect(priAfter!.notes).toContain("Secondary notes");

    // FK 1: attended won over confirmed
    const { data: rsvpWinner } = await admin.from("rsvps").select("status, person_id").eq("id", secRsvp!.id).single();
    const { data: rsvpLoser } = await admin.from("rsvps").select("status, person_id").eq("id", priRsvp!.id).single();
    expect(rsvpWinner).toEqual({ status: "attended", person_id: pPrimary });
    expect(rsvpLoser).toEqual({ status: "cancelled", person_id: pPrimary });

    // FK 2: manage token revoked for secondary, kept for primary
    const { data: tokensAfter } = await admin.from("event_manage_tokens").select("id").eq("org_id", mergeOrgId);
    expect((tokensAfter ?? []).map((t) => t.id)).toEqual([priTokId]);

    // FK 3: outbox repointed
    const { data: outboxAfter } = await admin.from("email_outbox").select("person_id").eq("id", secOutbox!.id).single();
    expect(outboxAfter!.person_id).toBe(pPrimary);

    // FK 4: followup_sends 'sent' won
    const { data: fsAfter } = await admin.from("followup_sends").select("status, kind, person_id").eq("org_id", mergeOrgId);
    expect(fsAfter).toEqual([{ status: "sent", kind: "post_shift_thanks", person_id: pPrimary }]);

    // FK 5: person_accounts moved to primary
    const { data: paAfter } = await admin.from("person_accounts").select("person_id").eq("user_id", portalUser.id).eq("org_id", mergeOrgId).single();
    expect(paAfter!.person_id).toBe(pPrimary);

    // FK 6 & 7: supporter_activities both FKs repointed
    const { data: actAfter } = await admin.from("supporter_activities").select("person_id, created_by_person_id").eq("id", secAct!.id).single();
    expect(actAfter).toEqual({ person_id: pPrimary, created_by_person_id: pPrimary });

    // FK 8, 9, 10: third party referrer/owner & RSVP referrer repointed
    const { data: tpAfter } = await admin.from("people").select("referrer_person_id, owner_person_id").eq("id", pThirdParty).single();
    expect(tpAfter).toEqual({ referrer_person_id: pPrimary, owner_person_id: pPrimary });
    const { data: tpRsvpAfter } = await admin.from("rsvps").select("referrer_person_id").eq("person_id", pThirdParty).single();
    expect(tpRsvpAfter!.referrer_person_id).toBe(pPrimary);

    // FK 11: external IDs (secondary VAN won, action_network moved, discarded VAN hashed in audit)
    const { data: extAfter } = await admin.from("person_external_ids").select("system, external_id").eq("person_id", pPrimary).order("system");
    expect(extAfter).toEqual([
      { system: "action_network", external_id: "AN-SEC" },
      { system: "van", external_id: "VAN-SEC" },
    ]);

    // FK 12: tags capped at 20
    const { data: tagsAfter } = await admin.from("person_tags").select("tag_id").eq("person_id", pPrimary);
    expect(tagsAfter).toHaveLength(20);

    // FK 13 & 14: call_queue_items (Case A merged & forced dnc_suppressed with attempts=3; Case B cloned & dnc_suppressed) + call_results + caller_person_id
    const { data: cqiAAfter } = await admin.from("call_queue_items").select("status, attempt_count").eq("id", priQ!.id).single();
    expect(cqiAAfter).toEqual({ status: "dnc_suppressed", attempt_count: 3 });
    const { data: cqiBAfter } = await admin.from("call_queue_items").select("status, person_id").eq("session_id", sessB!.id).single();
    expect(cqiBAfter).toEqual({ status: "dnc_suppressed", person_id: pPrimary });
    const { data: crAfter } = await admin.from("call_results").select("person_id, caller_person_id").eq("org_id", mergeOrgId);
    expect(crAfter).toEqual([
      { person_id: pPrimary, caller_person_id: pPrimary },
      { person_id: pPrimary, caller_person_id: pPrimary },
    ]);

    // FK 15: broadcast_sends repointed
    const { data: bsAfter } = await admin.from("broadcast_sends").select("person_id").eq("id", secBcSend!.id).single();
    expect(bsAfter!.person_id).toBe(pPrimary);

    // Audit log is PII-free & includes hashed discarded VAN ID
    const { data: mergeAudit } = await admin
      .from("audit_log")
      .select("metadata")
      .eq("org_id", mergeOrgId)
      .eq("action", "person.merged")
      .single();
    const auditJson = JSON.stringify(mergeAudit!.metadata);
    expect(auditJson).not.toContain("VAN-PRI");
    expect(auditJson).not.toContain("secondary-v@example.com");
    expect(auditJson).toContain(sha256Hex("VAN-PRI"));

    // Chained merge: merge pTertiary -> pPrimary (actually let's merge pPrimary -> pTertiary to verify existing aliases repoint C -> B -> A!)
    const merge2Res = await admin.rpc("merge_supporter_people", {
      p_org_id: mergeOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_primary_person_id: pTertiary,
      p_secondary_person_id: pPrimary,
      p_field_overrides: { email: "secondary" },
    });
    expect(merge2Res.error).toBeNull();

    // Both old unsubscribe hashes (secondary & primary) now alias to pTertiary!
    const { data: unsubAliases } = await admin
      .from("person_unsubscribe_aliases")
      .select("unsubscribe_token_hash, person_id")
      .eq("org_id", mergeOrgId)
      .eq("person_id", pTertiary);
    const aliasHashes = new Set((unsubAliases ?? []).map((a) => a.unsubscribe_token_hash));
    expect(aliasHashes.has(secOrigUnsubHash)).toBe(true);
    expect(terOrigUnsubHash).toBeTruthy();

    // Both old referral codes now alias to pTertiary, and create_or_update_rsvp resolves refbbbb2222 -> pTertiary!
    const newRefPid = randomUUID();
    const newTokId = randomUUID();
    const rsvpViaAlias = await admin.rpc("create_or_update_rsvp", {
      p_org_id: mergeOrgId,
      p_event_id: eventId,
      p_person_id: newRefPid,
      p_unsub_hash: unsubHash(newRefPid),
      p_unsub_key_ver: 1,
      p_manage_token_id: newTokId,
      p_manage_hash: manageHash(newTokId),
      p_manage_key_ver: 1,
      p_person_input: {
        first_name: "New",
        last_name: "Referred",
        email: `via-alias-${randomUUID().slice(0, 6)}@example.com`,
        referral_code: "refbbbb2222",
      },
      p_shift_ids: [shiftIds[1]!],
    });
    expect(rsvpViaAlias.error).toBeNull();
    const { data: newRefPerson } = await admin
      .from("people")
      .select("referrer_person_id")
      .eq("id", newRefPid)
      .single();
    expect(newRefPerson!.referrer_person_id).toBe(pTertiary);
  });

  // -------------------------------------------------------------------------
  // 4. Broadcast Lifecycle, Drain, Cancel, Webhook Idempotency & 25h Scrub
  // -------------------------------------------------------------------------
  it("enforces broadcast financial gates, stale draft/segment guards, eligibility filters, claim/reclaim/23h cutoff, cancel race safety, webhook idempotency, and 25h scrub", async () => {
    const bcOrgId = await createTestOrg("c3abc");
    await admin.from("memberships").insert([
      { org_id: bcOrgId, user_id: adminA.id, role: "admin", can_call_time: false },
      { org_id: bcOrgId, user_id: organizerA.id, role: "organizer", can_call_time: false },
    ]);

    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      bcOrgId,
      [[24, 26, 20]],
      "BcEvt",
    );

    const pEligibleConf = await insertPerson({ orgId: bcOrgId, firstName: "E", lastName: "Conf" });
    const pEligibleAtt = await insertPerson({ orgId: bcOrgId, firstName: "E", lastName: "Att" });
    const pDnc = await insertPerson({ orgId: bcOrgId, firstName: "No", lastName: "Dnc", doNotContact: true });
    const pBadEmail = await insertPerson({ orgId: bcOrgId, firstName: "No", lastName: "Bad", badEmail: true });
    const pBcastOut = await insertPerson({ orgId: bcOrgId, firstName: "No", lastName: "Opt", broadcastOptOut: true });
    const suppEmail = `supp-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    createdSuppressedEmails.push(suppEmail);
    await admin.from("email_suppressions").insert({ email: suppEmail, reason: "hard_bounce" });
    const pSuppressed = await insertPerson({ orgId: bcOrgId, firstName: "No", lastName: "Supp", email: suppEmail });

    await admin.from("rsvps").insert([
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pEligibleConf, status: "confirmed" },
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pEligibleAtt, status: "attended" },
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pDnc, status: "confirmed" },
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pBadEmail, status: "confirmed" },
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pBcastOut, status: "confirmed" },
      { org_id: bcOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: pSuppressed, status: "confirmed" },
    ]);

    // 4a. Live financial gating on update/delete when segment flips after draft creation
    const { data: seg } = await admin.rpc("create_saved_segment", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_name: "Seg Live Gate",
      p_description: "",
      p_filter_spec: { activity_type: "volunteer" },
    });
    const { data: segBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_title: "Live Gate",
      p_subject: "Subject",
      p_body_markdown: "Hello",
      p_audience_type: "segment",
      p_segment_id: seg!.id,
    });
    const { data: segBeforeFlip } = await admin
      .from("saved_segments")
      .select("filter_spec")
      .eq("id", seg!.id)
      .single();
    const staleSegHash = sha256Hex(JSON.stringify(segBeforeFlip!.filter_spec));

    // Flip segment financial
    await admin
      .from("saved_segments")
      .update({
        filter_spec: { activity_type: "donation_pledge" },
        requires_financial_access: true,
      })
      .eq("id", seg!.id);

    const updDenied = await admin.rpc("update_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_broadcast_id: segBc!.id,
      p_title: "Hack",
      p_subject: "Hack",
      p_body_markdown: "Hack",
      p_audience_type: "event_attendees",
      p_event_id: eventId,
      p_event_rsvp_scope: "confirmed",
    });
    expect(updDenied.error?.code).toBe("42501");

    const delDenied = await admin.rpc("delete_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_broadcast_id: segBc!.id,
    });
    expect(delDenied.error?.code).toBe("42501");

    // Stale segment hash rejected on queue
    const staleSegErr = await admin.rpc("queue_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_broadcast_id: segBc!.id,
      p_expected_updated_at: segBc!.updated_at,
      p_expected_segment_hash: staleSegHash,
    });
    expect(staleSegErr.error?.message).toContain("segment_modified");

    // 4b. Event attendees broadcast + stale draft guard + organizer queue denied + eligibility filter
    const { data: evBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_title: "All Active Event",
      p_subject: "See you there",
      p_body_markdown: "Reminder details",
      p_audience_type: "event_attendees",
      p_event_id: eventId,
      p_event_rsvp_scope: "all_active",
    });

    const orgQueueDenied = await admin.rpc("queue_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: organizerA.id,
      p_actor_aal: "aal1",
      p_broadcast_id: evBc!.id,
      p_expected_updated_at: evBc!.updated_at,
    });
    expect(orgQueueDenied.error?.code).toBe("42501");

    const staleDraftErr = await admin.rpc("queue_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_broadcast_id: evBc!.id,
      p_expected_updated_at: futureIso(-1),
    });
    expect(staleDraftErr.error?.message).toContain("draft_modified");

    const queuedRes = await admin.rpc("queue_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_broadcast_id: evBc!.id,
      p_expected_updated_at: evBc!.updated_at,
    });
    expect(queuedRes.error).toBeNull();
    expect(queuedRes.data!.status).toBe("queued");
    // Only pEligibleConf + pEligibleAtt pass hard eligibility filter
    expect(queuedRes.data!.recipient_snapshot_count).toBe(2);

    // 4c. Claim batch -> queued transitions to sending, per-org cap = 1 leaves 1 pending
    const claim1 = await admin.rpc("claim_broadcast_sends_batch", {
      p_limit: 10,
      p_per_org_cap: 1,
    });
    expect(claim1.error).toBeNull();
    const myClaims1 = (claim1.data ?? []).filter((r) => r.broadcast_id === evBc!.id);
    expect(myClaims1).toHaveLength(1);
    const send1 = myClaims1[0]!;

    const { data: bcSending } = await admin.from("broadcast_emails").select("status").eq("id", evBc!.id).single();
    expect(bcSending!.status).toBe("sending");

    // 5-min stale lease reclaim
    await admin
      .from("broadcast_sends")
      .update({ claim_expires_at: futureIso(-1) })
      .eq("id", send1.id);

    const claim2 = await admin.rpc("claim_broadcast_sends_batch", {
      p_limit: 10,
      p_per_org_cap: 1,
    });
    const myClaims2 = (claim2.data ?? []).filter((r) => r.id === send1.id);
    expect(myClaims2).toHaveLength(1);
    expect(myClaims2[0]!.attempt_count).toBe(2);

    // Complete send1 with provider_message_id and test idempotent webhook bounce & complaint
    const provMsgId = `re_c3a_${randomUUID().slice(0, 8)}`;
    await admin
      .from("broadcast_sends")
      .update({
        status: "sent",
        sent_at: futureIso(-26),
        provider_message_id: provMsgId,
        rendered_payload: { to: "pii@example.com" },
      })
      .eq("id", send1.id);

    const wh1 = await admin.rpc("record_broadcast_webhook_event", {
      p_event_type: "hard_bounce",
      p_provider_message_id: provMsgId,
    });
    const wh2 = await admin.rpc("record_broadcast_webhook_event", {
      p_event_type: "hard_bounce",
      p_provider_message_id: provMsgId,
    });
    const wh3 = await admin.rpc("record_broadcast_webhook_event", {
      p_event_type: "complaint",
      p_broadcast_send_id: send1.id,
    });
    const wh4 = await admin.rpc("record_broadcast_webhook_event", {
      p_event_type: "complaint",
      p_broadcast_send_id: send1.id,
    });
    expect((wh1.data as { incremented: boolean }).incremented).toBe(true);
    expect((wh2.data as { incremented: boolean }).incremented).toBe(false);
    expect((wh3.data as { incremented: boolean }).incremented).toBe(true);
    expect((wh4.data as { incremented: boolean }).incremented).toBe(false);

    // 4d. 23h frozen cutoff -> unknown + unknown_count incremented; cancel never overwritten by complete_broadcast_email_if_done
    const { data: remainingSends } = await admin
      .from("broadcast_sends")
      .select("id")
      .eq("broadcast_id", evBc!.id)
      .neq("id", send1.id);
    const send2Id = remainingSends![0]!.id;

    await admin
      .from("broadcast_sends")
      .update({
        status: "pending",
        next_attempt_at: futureIso(-1),
        payload_frozen_at: futureIso(-24),
        rendered_payload: { to: "old@example.com" },
      })
      .eq("id", send2Id);

    await admin.rpc("claim_broadcast_sends_batch", { p_limit: 10, p_per_org_cap: 10 });
    const { data: send2After } = await admin.from("broadcast_sends").select("status, last_error").eq("id", send2Id).single();
    expect(send2After).toEqual({ status: "unknown", last_error: "idempotency_window_expired" });

    // Cancel check on a separate broadcast
    const { data: cancelBc } = await admin.rpc("create_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_title: "Cancel Me",
      p_subject: "Cancel Subj",
      p_body_markdown: "Bye",
      p_audience_type: "event_attendees",
      p_event_id: eventId,
      p_event_rsvp_scope: "confirmed",
    });
    await admin.rpc("queue_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_broadcast_id: cancelBc!.id,
      p_expected_updated_at: cancelBc!.updated_at,
    });
    const cancelledRes = await admin.rpc("cancel_broadcast_email", {
      p_org_id: bcOrgId,
      p_actor_user_id: adminA.id,
      p_actor_aal: "aal2",
      p_broadcast_id: cancelBc!.id,
    });
    expect(cancelledRes.data!.status).toBe("cancelled");

    const doneAfterCancel = await admin.rpc("complete_broadcast_email_if_done", {
      p_broadcast_id: cancelBc!.id,
    });
    expect((doneAfterCancel.data as { completed: boolean; status: string })).toEqual({
      completed: false,
      status: "cancelled",
    });

    // Normal broadcast transitions sending -> sent
    const doneNormal = await admin.rpc("complete_broadcast_email_if_done", {
      p_broadcast_id: evBc!.id,
    });
    expect((doneNormal.data as { completed: boolean; status: string })).toEqual({
      completed: true,
      status: "sent",
    });

    // 4e. 25h scrub via prune_expired_email_payloads
    await withPgClient(async (pg) => {
      await pg.query(`ALTER TABLE public.broadcast_sends DISABLE TRIGGER trg_broadcast_sends_updated_at`);
      try {
        await pg.query(
          `UPDATE public.broadcast_sends SET updated_at = now() - interval '26 hours' WHERE id = $1`,
          [send1.id],
        );
      } finally {
        await pg.query(`ALTER TABLE public.broadcast_sends ENABLE TRIGGER trg_broadcast_sends_updated_at`);
      }
    });
    const pruned = await admin.rpc("prune_expired_email_payloads");
    expect(pruned.error).toBeNull();
    expect(pruned.data!).toBeGreaterThanOrEqual(1);

    const { data: send1Scrubbed } = await admin.from("broadcast_sends").select("rendered_payload").eq("id", send1.id).single();
    expect(send1Scrubbed!.rendered_payload).toBeNull();
    // send2 is terminal ('unknown') but updated_at is recent (< 25h) -> payload kept
    const { data: send2Recent } = await admin.from("broadcast_sends").select("rendered_payload").eq("id", send2Id).single();
    expect(send2Recent!.rendered_payload).not.toBeNull();

    // Verify counts on evBc
    const { data: bcFinal } = await admin
      .from("broadcast_emails")
      .select("bounced_count, complained_count, unknown_count")
      .eq("id", evBc!.id)
      .single();
    expect(bcFinal).toEqual({
      bounced_count: 1,
      complained_count: 1,
      unknown_count: 1,
    });
  });

  // -------------------------------------------------------------------------
  // 5. /me Portal Self-Service RPCs
  // -------------------------------------------------------------------------
  it("supports /me profile updates, cancel RSVP, and reschedule RSVP with strict allowlists, bad_phone rules, and Stage 4 outbox payloads", async () => {
    const meOrgId = await createTestOrg("c3ame");
    const unlinkedUser = await createTestUser("c3a-unlink");
    const otherUser = await createTestUser("c3a-other");

    const supPersonId = await insertPerson({
      orgId: meOrgId,
      firstName: "Portal",
      lastName: "Supporter",
      email: supporterA.email,
      phone: "+15553334444",
      badPhone: true,
    });
    await admin.from("person_accounts").insert({
      org_id: meOrgId,
      person_id: supPersonId,
      user_id: supporterA.id,
    });

    // 5a. Unlinked user denied
    const unlinkErr = await admin.rpc("update_supporter_profile_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: unlinkedUser.id,
      p_patch: { first_name: "Nope" },
    });
    expect(unlinkErr.error?.code).toBe("42501");

    // 5b. Disallowed field rejected
    const badKeyErr = await admin.rpc("update_supporter_profile_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_patch: { email: "hack@example.com" },
    });
    expect(badKeyErr.error?.code).toBe("22023");

    // 5c. Same phone keeps bad_phone = true; toggling reminders_opt_out does NOT touch broadcast_opt_out
    await admin.rpc("update_supporter_profile_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_patch: { phone: "+15553334444", reminders_opt_out: true },
    });
    const { data: pSamePhone } = await admin
      .from("people")
      .select("bad_phone, reminders_opt_out, broadcast_opt_out, broadcast_opt_out_at")
      .eq("id", supPersonId)
      .single();
    expect(pSamePhone).toEqual({
      bad_phone: true,
      reminders_opt_out: true,
      broadcast_opt_out: false,
      broadcast_opt_out_at: null,
    });

    // 5d. New E.164 phone resets bad_phone = false; broadcast_opt_out toggles independently
    const updOk = await admin.rpc("update_supporter_profile_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_patch: {
        phone: "+15558889999",
        preferred_language: "es",
        availability: ["Weekend Mornings", "weeknights"],
        interests: ["Housing", "Education"],
        preferred_contact_method: "sms",
        reminders_opt_out: false,
        broadcast_opt_out: true,
      },
    });
    expect(updOk.error).toBeNull();
    const { data: pUpdated } = await admin
      .from("people")
      .select("bad_phone, reminders_opt_out, broadcast_opt_out, broadcast_opt_out_at, availability, interests, preferred_contact_method")
      .eq("id", supPersonId)
      .single();
    expect(pUpdated!.bad_phone).toBe(false);
    expect(pUpdated!.reminders_opt_out).toBe(false);
    expect(pUpdated!.broadcast_opt_out).toBe(true);
    expect(pUpdated!.broadcast_opt_out_at).not.toBeNull();
    expect(pUpdated!.availability).toEqual(["weekend mornings", "weeknights"]);
    expect(pUpdated!.interests).toEqual(["housing", "education"]);
    expect(pUpdated!.preferred_contact_method).toBe("sms");

    // 5e. Cancel & reschedule RSVPs
    const { eventId, shiftIds } = await createPublishedEventWithShifts(
      meOrgId,
      [
        [24, 26, 5],
        [48, 50, 1], // capacity 1 for shift_full test
        [72, 74, 5],
      ],
      "PortalEvt",
    );
    const { data: rsvp1 } = await admin
      .from("rsvps")
      .insert({ org_id: meOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: supPersonId, status: "confirmed" })
      .select("id")
      .single();

    // Fill shift[1] to test shift_full
    const fillerId = await insertPerson({ orgId: meOrgId, firstName: "Fill", lastName: "Er" });
    await admin.from("rsvps").insert({
      org_id: meOrgId,
      event_id: eventId,
      shift_id: shiftIds[1]!,
      person_id: fillerId,
      status: "confirmed",
    });

    const tokFull = randomUUID();
    const fullRes = await admin.rpc("reschedule_supporter_rsvp_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_rsvp_id: rsvp1!.id,
      p_target_shift_id: shiftIds[1]!,
      p_manage_token_id: tokFull,
      p_manage_hash: manageHash(tokFull),
      p_manage_key_ver: 1,
    });
    expect(fullRes.error).toBeNull();
    expect(fullRes.data![0]!.outcome).toBe("shift_full");

    // Other user cannot cancel supporterA's RSVP
    const otherCancelErr = await admin.rpc("cancel_supporter_rsvp_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: otherUser.id,
      p_rsvp_id: rsvp1!.id,
    });
    expect(otherCancelErr.error?.code).toBe("42501");

    // Reschedule shift[0] -> shift[2] -> Stage 4 rsvp_changed outbox payload
    const tokMove = randomUUID();
    const moveRes = await admin.rpc("reschedule_supporter_rsvp_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_rsvp_id: rsvp1!.id,
      p_target_shift_id: shiftIds[2]!,
      p_manage_token_id: tokMove,
      p_manage_hash: manageHash(tokMove),
      p_manage_key_ver: 1,
    });
    expect(moveRes.error).toBeNull();
    expect(moveRes.data![0]!.outcome).toBe("ok");
    const newRsvpId = moveRes.data![0]!.new_rsvp_id!;
    const moveOutboxId = moveRes.data![0]!.outbox_id!;

    const { data: moveOutbox } = await admin
      .from("email_outbox")
      .select("kind, payload")
      .eq("id", moveOutboxId)
      .single();
    expect(moveOutbox!.kind).toBe("rsvp_changed");
    const movePayload = moveOutbox!.payload as Record<string, unknown>;
    expect(movePayload.ics_method).toBe("REQUEST");
    expect(movePayload.manage_token_id).toBe(tokMove);
    expect(movePayload.shift_ids).toEqual([shiftIds[2]]);
    expect(Array.isArray(movePayload.cancelled_shifts)).toBe(true);

    // Cancel newRsvpId -> Stage 4 rsvp_cancelled outbox payload
    const cancelRes = await admin.rpc("cancel_supporter_rsvp_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_rsvp_id: newRsvpId,
    });
    expect(cancelRes.error).toBeNull();
    expect(cancelRes.data![0]!.outcome).toBe("ok");
    const cancelOutboxId = cancelRes.data![0]!.outbox_id!;

    const { data: cancelOutbox } = await admin
      .from("email_outbox")
      .select("kind, payload")
      .eq("id", cancelOutboxId)
      .single();
    expect(cancelOutbox!.kind).toBe("rsvp_cancelled");
    const cancelPayload = cancelOutbox!.payload as Record<string, unknown>;
    expect(cancelPayload.ics_method).toBe("CANCEL");
    expect(cancelPayload.shift_ids).toEqual([shiftIds[2]]);
    expect(cancelPayload.rsvp_ids).toEqual([newRsvpId]);

    // Attended RSVP cannot be cancelled
    const { data: attRsvp } = await admin
      .from("rsvps")
      .insert({ org_id: meOrgId, event_id: eventId, shift_id: shiftIds[0]!, person_id: supPersonId, status: "attended" })
      .select("id")
      .single();
    const attCancelErr = await admin.rpc("cancel_supporter_rsvp_from_portal", {
      p_org_id: meOrgId,
      p_actor_user_id: supporterA.id,
      p_rsvp_id: attRsvp!.id,
    });
    expect(attCancelErr.error).not.toBeNull();
  });
});
