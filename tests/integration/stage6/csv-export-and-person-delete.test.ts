import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GET as rosterCsvGet } from "@/app/api/orgs/[orgSlug]/events/[eventId]/export.csv/route";
import { DELETE as personDelete } from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { GET as peopleCsvGet } from "@/app/api/orgs/[orgSlug]/people/export.csv/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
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

describe("Stage 6 CSV exports, role/MFA/suspended guards, audit_log & person deletion", () => {
  it("enforces role/MFA/suspension rules, neutralizes CSV formulas while preserving E.164 phones, logs audit_log, and preserves notification_log.org_id on person delete", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s6csv");
    const adminEmail = `s6-admin-${randomUUID()}@example.com`;
    const orgEmail = `s6-organizer-${randomUUID()}@example.com`;

    const adminUserId = (
      await admin.auth.admin.createUser({ email: adminEmail, email_confirm: true })
    ).data.user!.id;
    const organizerUserId = (
      await admin.auth.admin.createUser({ email: orgEmail, email_confirm: true })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 6 CSV Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin.from("memberships").insert([
      { org_id: orgId, user_id: adminUserId, role: "admin" },
      { org_id: orgId, user_id: organizerUserId, role: "organizer" },
    ]);

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "CSV Export Rally",
            event_type: "meeting",
            location_type: "in_person",
            address_text: "200 Oak St",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            event_id: eventId,
            org_id: orgId,
            starts_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
            capacity: 25,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const formulaPersonId = randomUUID();
      const noRsvpPersonId = randomUUID();
      await admin.from("people").insert([
        {
          id: formulaPersonId,
          org_id: orgId,
          first_name: "=SUM(1,2)",
          last_name: "  \tInjected",
          email: `formula-${randomUUID().slice(0, 6)}@example.com`,
          phone: "+12025550123",
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: formulaPersonId,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
        {
          id: noRsvpPersonId,
          org_id: orgId,
          first_name: "NoRsvp",
          last_name: "Person",
          email: `norsvp-${randomUUID().slice(0, 6)}@example.com`,
          phone: null,
          unsubscribe_key_version: 1,
          unsubscribe_token_hash: deriveVersionedToken({
            purpose: "unsubscribe",
            keyVersion: 1,
            rowId: noRsvpPersonId,
            secrets: TEST_SECRETS,
          }).tokenHash,
        },
      ]);

      const rsvpId = (
        await admin
          .from("rsvps")
          .insert({
            org_id: orgId,
            event_id: eventId,
            shift_id: shiftId,
            person_id: formulaPersonId,
            status: "attended",
          })
          .select("id")
          .single()
      ).data!.id;

      const notifLogId = (
        await admin
          .from("notification_log")
          .insert({
            org_id: orgId,
            rsvp_id: rsvpId,
            channel: "email",
            kind: "confirm",
            provider_message_id: "re_test_s6",
          })
          .select("id")
          .single()
      ).data!.id;

      // Sign in organizer (aal1 is fine for organizer) and admin (starts at aal1).
      const organizerJar = await signInUserViaMagicLink(orgEmail);
      const adminJar = await signInUserViaMagicLink(adminEmail);

      // 1. Organizer CAN export per-event & per-shift roster CSV with safe headers + formula neutralization + E.164 preserved.
      const rosterCsvRes = await rosterCsvGet(
        makeRequest(
          `/api/orgs/${orgSlug}/events/${eventId}/export.csv?shiftId=${shiftId}`,
          { jar: organizerJar },
        ),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(rosterCsvRes.status).toBe(200);
      expect(rosterCsvRes.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
      expect(rosterCsvRes.headers.get("Cache-Control")).toBe("no-store");
      expect(rosterCsvRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(rosterCsvRes.headers.get("Content-Disposition")).toContain('attachment; filename="');

      const rosterCsv = await rosterCsvRes.text();
      expect(rosterCsv).toContain('"\'=SUM(1,2)"');
      expect(rosterCsv).toContain("'\tInjected".replace("'", "'  ")); // '  \tInjected
      expect(rosterCsv).toContain(",+12025550123,");

      // 2. Organizer CANNOT export full org people CSV or delete a person (403).
      const orgPeopleCsv = await peopleCsvGet(
        makeRequest(`/api/orgs/${orgSlug}/people/export.csv`, { jar: organizerJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(orgPeopleCsv.status).toBe(403);

      const orgDeleteRes = await personDelete(
        makeRequest(`/api/orgs/${orgSlug}/people/${formulaPersonId}`, {
          method: "DELETE",
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug, personId: formulaPersonId }) },
      );
      expect(orgDeleteRes.status).toBe(403);

      // 3. Admin at aal1 MUST be blocked with 403 mfa_required on full people CSV & person delete.
      const adminAal1Csv = await peopleCsvGet(
        makeRequest(`/api/orgs/${orgSlug}/people/export.csv`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(adminAal1Csv.status).toBe(403);
      expect(((await adminAal1Csv.json()) as { code: string }).code).toBe("mfa_required");

      const adminAal1Del = await personDelete(
        makeRequest(`/api/orgs/${orgSlug}/people/${formulaPersonId}`, {
          method: "DELETE",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug, personId: formulaPersonId }) },
      );
      expect(adminAal1Del.status).toBe(403);
      expect(((await adminAal1Del.json()) as { code: string }).code).toBe("mfa_required");

      // Upgrade admin to aal2.
      await enrollAndVerifyTotp(adminJar);

      // 4. Suspend org -> admin aal2 full people CSV STILL works (and includes person w/ zero RSVPs!),
      //    while person delete is BLOCKED (403 org_suspended).
      await admin.from("orgs").update({ status: "suspended", suspended_at: new Date().toISOString() }).eq("id", orgId);

      const suspPeopleCsvRes = await peopleCsvGet(
        makeRequest(`/api/orgs/${orgSlug}/people/export.csv`, { jar: adminJar }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(suspPeopleCsvRes.status).toBe(200);
      expect(suspPeopleCsvRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(suspPeopleCsvRes.headers.get("Cache-Control")).toBe("no-store");
      const fullCsv = await suspPeopleCsvRes.text();
      expect(fullCsv).toContain("NoRsvp");
      expect(fullCsv).toContain('"\'=SUM(1,2)"');
      expect(fullCsv).toContain(",+12025550123,");

      const suspDeleteRes = await personDelete(
        makeRequest(`/api/orgs/${orgSlug}/people/${formulaPersonId}`, {
          method: "DELETE",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug, personId: formulaPersonId }) },
      );
      expect(suspDeleteRes.status).toBe(403);
      expect(((await suspDeleteRes.json()) as { code: string }).code).toBe("org_suspended");

      // 5. Reactivate org -> admin aal2 deletes formulaPersonId:
      //    - writes PII-free audit_log (person.deleted)
      //    - notification_log row survives with rsvp_id = NULL AND org_id PRESERVED!
      await admin.from("orgs").update({ status: "active", suspended_at: null }).eq("id", orgId);

      const deleteRes = await personDelete(
        makeRequest(`/api/orgs/${orgSlug}/people/${formulaPersonId}`, {
          method: "DELETE",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug, personId: formulaPersonId }) },
      );
      expect(deleteRes.status).toBe(200);

      const { data: notifAfter } = await admin
        .from("notification_log")
        .select("id, org_id, rsvp_id")
        .eq("id", notifLogId)
        .single();
      expect(notifAfter).toEqual({
        id: notifLogId,
        org_id: orgId,
        rsvp_id: null,
      });

      const { data: auditRows } = await admin
        .from("audit_log")
        .select("action, target_id, metadata")
        .eq("org_id", orgId);

      const actions = (auditRows ?? []).map((r) => r.action);
      expect(actions).toContain("export.roster_csv");
      expect(actions).toContain("export.people_csv");
      expect(actions).toContain("person.deleted");

      const delAudit = (auditRows ?? []).find((r) => r.action === "person.deleted")!;
      expect(delAudit.target_id).toBe(formulaPersonId);
      expect(JSON.stringify(delAudit.metadata)).not.toContain("@example.com");
      expect(JSON.stringify(delAudit.metadata)).not.toContain("+12025550123");
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(adminUserId);
      await admin.auth.admin.deleteUser(organizerUserId);
    }
  });
});
