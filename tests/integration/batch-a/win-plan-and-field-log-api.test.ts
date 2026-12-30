import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GET as exportCsvGet } from "@/app/api/orgs/[orgSlug]/field-log/export.csv/route";
import {
  DELETE as fieldLogDelete,
  PATCH as fieldLogPatch,
} from "@/app/api/orgs/[orgSlug]/field-log/[id]/route";
import {
  GET as fieldLogGet,
  POST as fieldLogPost,
} from "@/app/api/orgs/[orgSlug]/field-log/route";
import {
  GET as winPlanGet,
  PUT as winPlanPut,
} from "@/app/api/orgs/[orgSlug]/win-plan/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { addCalendarDays, todayInTimeZone } from "@/lib/win-plan";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

const TEST_SECRETS = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage A3 Win Plan & Field Log API routes, RBAC, idempotency, scale & CSV export", () => {
  it("enforces platform_admin (aal1/aal2), admin (aal1/aal2), organizer, ownership, cross-tenant, idempotency & suspended-org rules", async () => {
    const admin = createSupabaseAdminClient();
    const orgASlug = slug("baa3");
    const orgBSlug = slug("bab3");

    const adminAEmail = `ba-adm-${randomUUID()}@example.com`;
    const orgAEmail = `ba-org-${randomUUID()}@example.com`;
    const orgA2Email = `ba-org2-${randomUUID()}@example.com`;
    const platEmail = `ba-plat-${randomUUID()}@example.com`;

    const [adminAId, orgAUserId, orgA2UserId, platUserId] = (
      await Promise.all(
        [adminAEmail, orgAEmail, orgA2Email, platEmail].map((email) =>
          admin.auth.admin.createUser({ email, email_confirm: true }),
        ),
      )
    ).map((r) => r.data.user!.id) as [string, string, string, string];

    const orgAId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch A API Org A",
          slug: orgASlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    const orgBId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch A API Org B",
          slug: orgBSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin.from("platform_admins").insert({ user_id: platUserId });
    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: adminAId, role: "admin" },
      { org_id: orgAId, user_id: orgAUserId, role: "organizer" },
      { org_id: orgAId, user_id: orgA2UserId, role: "organizer" },
    ]);

    try {
      const todayNy = todayInTimeZone("America/New_York");
      const tomorrowNy = addCalendarDays(todayNy, 1);
      const electionDate = addCalendarDays(todayNy, 90);

      // Events & shifts for cross-org FK check + underfilled_shifts + captain_candidates
      const evAId = (
        await admin
          .from("events")
          .insert({
            org_id: orgAId,
            title: "Org A Canvass",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const evADraftId = (
        await admin
          .from("events")
          .insert({
            org_id: orgAId,
            title: "Org A Draft",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "101 Main St",
            status: "draft",
          })
          .select("id")
          .single()
      ).data!.id;

      const evBId = (
        await admin
          .from("events")
          .insert({
            org_id: orgBId,
            title: "Org B Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "200 Other St",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const shiftA1Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgAId,
            event_id: evAId,
            starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
            capacity: 4,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const shiftA2Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgAId,
            event_id: evAId,
            starts_at: new Date(Date.now() + 48 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 50 * 3600_000).toISOString(),
            capacity: 4,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("shifts").insert({
        org_id: orgAId,
        event_id: evADraftId,
        starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
        ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
        capacity: 10,
        status: "active",
      });

      const shiftBId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgBId,
            event_id: evBId,
            starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
            capacity: 4,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      // Seed RSVPs for underfilled_shifts (no_show excluded from occupancy!) & captain_candidates:
      // - person1 attended BOTH shiftA1 and shiftA2 -> qualifies (2 distinct shifts)
      // - person2 is no_show on shiftA1 -> excluded from taken_spots (so 1/4 = 25% < 50% -> underfilled!)
      const p1Id = randomUUID();
      const p2Id = randomUUID();
      await admin.from("people").insert([
        {
          id: p1Id,
          org_id: orgAId,
          first_name: "Ada",
          last_name: "Captain",
          email: `ada-${randomUUID().slice(0, 6)}@example.com`,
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
          org_id: orgAId,
          first_name: "Sam",
          last_name: "NoShow",
          email: `sam-${randomUUID().slice(0, 6)}@example.com`,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: p2Id,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
      ]);
      await admin.from("rsvps").insert([
        { org_id: orgAId, event_id: evAId, shift_id: shiftA1Id, person_id: p1Id, status: "attended" },
        { org_id: orgAId, event_id: evAId, shift_id: shiftA2Id, person_id: p1Id, status: "attended" },
        { org_id: orgAId, event_id: evAId, shift_id: shiftA1Id, person_id: p2Id, status: "no_show" },
      ]);

      // Sign in all 4 users
      const organizerJar = await signInUserViaMagicLink(orgAEmail);
      const organizer2Jar = await signInUserViaMagicLink(orgA2Email);
      const adminJar = await signInUserViaMagicLink(adminAEmail);
      const platJar = await signInUserViaMagicLink(platEmail);

      // 1. Unsaved GET /win-plan returns isDefault: true and writes NO row.
      const orgWpGet = await winPlanGet(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, { jar: organizerJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(orgWpGet.status).toBe(200);
      const orgWpData = (await orgWpGet.json()) as {
        isDefault: boolean;
        captainCandidateCount: number;
        captainCandidates: unknown[];
        underfilledShifts: Array<{ shift_id: string; event_id: string; taken_spots: number }>;
      };
      expect(orgWpData.isDefault).toBe(true);
      // Organizer sees count ONLY, zero names!
      expect(orgWpData.captainCandidateCount).toBe(1);
      expect(orgWpData.captainCandidates).toEqual([]);
      // Only published active shifts in next 72h with taken_spots (confirmed+attended) < 50%
      const underA1 = orgWpData.underfilledShifts.find((s) => s.shift_id === shiftA1Id);
      expect(underA1?.taken_spots).toBe(1); // no_show excluded!
      expect(orgWpData.underfilledShifts.find((s) => s.event_id === undefined)).toBeUndefined();
      expect(orgWpData.underfilledShifts).toHaveLength(2); // shiftA1 & shiftA2 (NOT draft event)

      const { data: shouldBeNull } = await admin
        .from("win_plan_settings")
        .select("org_id")
        .eq("org_id", orgAId)
        .maybeSingle();
      expect(shouldBeNull).toBeNull();

      // 2. aal1 admin on PUT /win-plan and aal1 platform_admin on GET /win-plan MUST get 403 mfa_required.
      const validSettings = {
        electionDate,
        campaignStartDate: null,
        registeredVoters: 40000,
        expectedTurnoutPct: 0.35,
        winThresholdPct: 0.52,
        baselineSupportPct: 0.4,
        targetContactRate: 0.25,
        targetSupportIdRate: 0.35,
        targetContactsPerShift: 20,
        supportIdBuffer: 1.15,
      };
      const adminAal1Put = await winPlanPut(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, {
          method: "PUT",
          jar: adminJar,
          json: validSettings,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(adminAal1Put.status).toBe(403);
      expect(((await adminAal1Put.json()) as { code: string }).code).toBe("mfa_required");

      const platAal1Get = await winPlanGet(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, { jar: platJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(platAal1Get.status).toBe(403);
      expect(((await platAal1Get.json()) as { code: string }).code).toBe("mfa_required");

      // Upgrade platform_admin and org admin to aal2.
      await enrollAndVerifyTotp(platJar);
      await enrollAndVerifyTotp(adminJar);

      // 3. Stage 8: platform_admin (aal2) WITHOUT membership is read-only (CAN GET, CANNOT PUT /win-plan);
      // org admin (aal2) CAN PUT /win-plan & see captain names.
      const platGetRes = await winPlanGet(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, { jar: platJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(platGetRes.status).toBe(200);

      const platPutRes = await winPlanPut(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, {
          method: "PUT",
          jar: platJar,
          json: validSettings,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(platPutRes.status).toBe(403);

      const adminPutRes = await winPlanPut(
        makeRequest(`/api/orgs/${orgASlug}/win-plan`, {
          method: "PUT",
          jar: adminJar,
          json: validSettings,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(adminPutRes.status).toBe(200);
      const adminWpBody = (await adminPutRes.json()) as {
        isDefault: boolean;
        captainCandidates: Array<{ first_name: string; attended_shift_count: number }>;
      };
      expect(adminWpBody.isDefault).toBe(false);
      expect(adminWpBody.captainCandidates[0]).toMatchObject({
        first_name: "Ada",
        attended_shift_count: 2,
      });

      const { data: wpAudit } = await admin
        .from("audit_log")
        .select("action, metadata")
        .eq("org_id", orgAId)
        .eq("action", "win_plan.updated")
        .single();
      expect((wpAudit?.metadata as { actor_role: string }).actor_role).toBe("admin");

      // platform_admin WITHOUT membership CANNOT POST /field-log or export CSV
      const platFlPost = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: platJar,
          json: {
            activityDate: todayNy,
            activityType: "canvass",
            volunteersAttended: 1,
            attempts: 10,
            contacts: 2,
            supportIds: 1,
            idempotencyKey: `plat-${randomUUID()}`,
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(platFlPost.status).toBe(403);

      // 4. Validation & server-derived date: future date, invalid FK, invariants -> 422
      const futureRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: {
            activityDate: tomorrowNy,
            activityType: "canvass",
            volunteersAttended: 1,
            attempts: 10,
            contacts: 2,
            supportIds: 1,
            idempotencyKey: `fut-${randomUUID()}`,
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(futureRes.status).toBe(422);

      const crossOrgFkRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: {
            activityDate: todayNy,
            activityType: "canvass",
            volunteersAttended: 1,
            attempts: 10,
            contacts: 2,
            supportIds: 1,
            eventId: evBId,
            shiftId: shiftBId,
            idempotencyKey: `xfk-${randomUUID()}`,
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(crossOrgFkRes.status).toBe(422);

      const badInvariantRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: {
            activityDate: todayNy,
            activityType: "canvass",
            volunteersAttended: 1,
            attempts: 5,
            contacts: 10,
            supportIds: 0,
            idempotencyKey: `inv-${randomUUID()}`,
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(badInvariantRes.status).toBe(422);

      // 5. Create entry + matching replay (200) + conflicting replay (409 with existing_entry)
      const idemKey = `idem-${randomUUID()}`;
      const baseEntryPayload = {
        activityDate: todayNy,
        activityType: "canvass",
        volunteersAttended: 3,
        attempts: 50,
        contacts: 15,
        supportIds: 6,
        notes: "=SUM(1,2) great shift",
        eventId: evAId,
        shiftId: shiftA1Id,
        idempotencyKey: idemKey,
      };
      const createRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: baseEntryPayload,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(createRes.status).toBe(201);
      const createdEntry = ((await createRes.json()) as { entry: { id: string } }).entry;

      // Matching replay -> 200 { duplicate: true, entry }
      const dupRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: baseEntryPayload,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(dupRes.status).toBe(200);
      expect(((await dupRes.json()) as { duplicate: boolean }).duplicate).toBe(true);

      // Differing payload replay -> 409 { code: 'idempotency_conflict', existing_entry }
      const conflictRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: { ...baseEntryPayload, contacts: 16 },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as {
        code: string;
        existing_entry: { id: string; contacts: number };
      };
      expect(conflictBody.code).toBe("idempotency_conflict");
      expect(conflictBody.existing_entry.id).toBe(createdEntry.id);
      expect(conflictBody.existing_entry.contacts).toBe(15);

      // 6. Ownership check: organizer 2 CANNOT edit organizer 1's entry (both API & SQL RPC).
      const otherEditRes = await fieldLogPatch(
        makeRequest(`/api/orgs/${orgASlug}/field-log/${createdEntry.id}`, {
          method: "PATCH",
          jar: organizer2Jar,
          json: {
            activityDate: todayNy,
            activityType: "canvass",
            volunteersAttended: 3,
            attempts: 50,
            contacts: 14,
            supportIds: 5,
            notes: "hijack",
            eventId: evAId,
            shiftId: shiftA1Id,
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, id: createdEntry.id }) },
      );
      expect(otherEditRes.status).toBe(403);

      // Direct SQL RPC ownership check
      const { error: sqlOwnErr } = await admin.rpc("update_field_log_entry", {
        p_org_id: orgAId,
        p_id: createdEntry.id,
        p_actor_user_id: orgA2UserId,
        p_activity_date: todayNy,
        p_activity_type: "canvass",
        p_volunteers_attended: 3,
        p_attempts: 50,
        p_contacts: 14,
        p_support_ids: 5,
        p_notes: "sql hijack",
        p_event_id: evAId,
        p_shift_id: shiftA1Id,
      });
      expect(sqlOwnErr?.code).toBe("42501");

      // Organizer CANNOT delete or export CSV
      const orgDelRes = await fieldLogDelete(
        makeRequest(`/api/orgs/${orgASlug}/field-log/${createdEntry.id}`, {
          method: "DELETE",
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, id: createdEntry.id }) },
      );
      expect(orgDelRes.status).toBe(403);

      const orgCsvRes = await exportCsvGet(
        makeRequest(`/api/orgs/${orgASlug}/field-log/export.csv`, {
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(orgCsvRes.status).toBe(403);

      // 7. GET /field-log joins event_title & shift_starts_at server-side
      const listRes = await fieldLogGet(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        entries: Array<{ event_title: string | null; shift_starts_at: string | null }>;
      };
      expect(listBody.entries[0]?.event_title).toBe("Org A Canvass");
      expect(listBody.entries[0]?.shift_starts_at).toBeTruthy();

      // 8. Suspend org: matching replay STILL returns 200, NEW insert returns 403, admin CSV STILL allowed!
      await admin.from("orgs").update({ status: "suspended", suspended_at: new Date().toISOString() }).eq("id", orgAId);

      const suspReplayRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: baseEntryPayload,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(suspReplayRes.status).toBe(200);

      const suspNewRes = await fieldLogPost(
        makeRequest(`/api/orgs/${orgASlug}/field-log`, {
          method: "POST",
          jar: organizerJar,
          json: { ...baseEntryPayload, idempotencyKey: `new-${randomUUID()}` },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(suspNewRes.status).toBe(403);

      const suspCsvRes = await exportCsvGet(
        makeRequest(`/api/orgs/${orgASlug}/field-log/export.csv`, {
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(suspCsvRes.status).toBe(200);
      expect(suspCsvRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(suspCsvRes.headers.get("Cache-Control")).toBe("no-store");
      const csvText = await suspCsvRes.text();
      expect(csvText).toContain("'=SUM(1,2) great shift");

      // Cross-tenant isolation: Org A admin cannot access Org B
      const crossGet = await winPlanGet(
        makeRequest(`/api/orgs/${orgBSlug}/win-plan`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug: orgBSlug }) },
      );
      expect(crossGet.status).toBe(403);
    } finally {
      await admin.from("orgs").delete().in("id", [orgAId, orgBId]);
      await Promise.all(
        [adminAId, orgAUserId, orgA2UserId, platUserId].map((id) =>
          admin.auth.admin.deleteUser(id),
        ),
      );
    }
  });

  it("aggregates >1,000 field_log rows in SQL (excluding 'other' from calibration & attendance pace) and exports filtered CSV completely", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("bascale");
    const adminEmail = `ba-scale-${randomUUID()}@example.com`;
    const adminUserId = (
      await admin.auth.admin.createUser({ email: adminEmail, email_confirm: true })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch A Scale Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin
      .from("memberships")
      .insert({ org_id: orgId, user_id: adminUserId, role: "admin" });

    try {
      const todayNy = todayInTimeZone("America/New_York");
      const oldDate = addCalendarDays(todayNy, -20);

      // Seed 1,050 rows: 1,000 canvass rows (oldDate) + 50 'other' rows (todayNy)
      const batchA = Array.from({ length: 500 }, (_, i) => ({
        org_id: orgId,
        logged_by: adminUserId,
        activity_date: oldDate,
        activity_type: "canvass",
        volunteers_attended: 1,
        attempts: 10,
        contacts: 2,
        support_ids: 1,
        notes: "",
        idempotency_key: `bulk-a-${i}`,
      }));
      const batchB = Array.from({ length: 500 }, (_, i) => ({
        org_id: orgId,
        logged_by: adminUserId,
        activity_date: oldDate,
        activity_type: "canvass",
        volunteers_attended: 1,
        attempts: 10,
        contacts: 2,
        support_ids: 1,
        notes: "",
        idempotency_key: `bulk-b-${i}`,
      }));
      const batchOther = Array.from({ length: 50 }, (_, i) => ({
        org_id: orgId,
        logged_by: adminUserId,
        activity_date: todayNy,
        activity_type: "other",
        volunteers_attended: 5,
        attempts: 10,
        contacts: 3,
        support_ids: 1,
        notes: i === 0 ? "=EVIL()" : "",
        idempotency_key: `bulk-o-${i}`,
      }));

      expect((await admin.from("field_log").insert(batchA)).error).toBeNull();
      expect((await admin.from("field_log").insert(batchB)).error).toBeNull();
      expect((await admin.from("field_log").insert(batchOther)).error).toBeNull();

      const adminJar = await signInUserViaMagicLink(adminEmail);
      await enrollAndVerifyTotp(adminJar);

      // Verify SQL aggregates ALL 1,050 rows (no 1,000-row PostgREST truncation!)
      const wpRes = await winPlanGet(
        makeRequest(`/api/orgs/${orgSlug}/win-plan`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(wpRes.status).toBe(200);
      const wp = (await wpRes.json()) as {
        totals: { volunteersAttended: number; attempts: number; contacts: number; supportIds: number };
        calibrationTotals: { attempts: number; contacts: number; volunteersWithPositive: number };
        rolling14d: { contacts: number; volunteersAttendedForPace: number };
      };
      expect(wp.totals.attempts).toBe(10500); // 1000*10 + 50*10
      expect(wp.totals.contacts).toBe(2150); // 1000*2 + 50*3
      expect(wp.totals.volunteersAttended).toBe(1250); // 1000*1 + 50*5
      // Calibration excludes 'other'
      expect(wp.calibrationTotals.attempts).toBe(10000);
      expect(wp.calibrationTotals.contacts).toBe(2000);
      expect(wp.calibrationTotals.volunteersWithPositive).toBe(1000);
      // Rolling 14d includes 'other' contacts, excludes 'other' volunteers_attended!
      expect(wp.rolling14d.contacts).toBe(150);
      expect(wp.rolling14d.volunteersAttendedForPace).toBe(0);

      // Full CSV export returns ALL 1,050 rows + header = 1,051 lines
      const allCsvRes = await exportCsvGet(
        makeRequest(`/api/orgs/${orgSlug}/field-log/export.csv`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(allCsvRes.status).toBe(200);
      const allLines = (await allCsvRes.text()).trimEnd().split("\r\n");
      expect(allLines).toHaveLength(1051);
      expect(allLines.join("\n")).toContain("'=EVIL()");

      // Filtered CSV export returns ONLY the 50 'other' rows + header = 51 lines
      const filteredRes = await exportCsvGet(
        makeRequest(
          `/api/orgs/${orgSlug}/field-log/export.csv?activityType=other`,
          { jar: adminJar },
        ),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(filteredRes.status).toBe(200);
      const filteredLines = (await filteredRes.text()).trimEnd().split("\r\n");
      expect(filteredLines).toHaveLength(51);

      const { data: exportAudits } = await admin
        .from("audit_log")
        .select("metadata")
        .eq("org_id", orgId)
        .eq("action", "field_log.exported")
        .order("created_at", { ascending: true });
      expect((exportAudits?.[0]?.metadata as { row_count: number }).row_count).toBe(1050);
      expect((exportAudits?.[1]?.metadata as { row_count: number }).row_count).toBe(50);
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(adminUserId);
    }
  });
});
