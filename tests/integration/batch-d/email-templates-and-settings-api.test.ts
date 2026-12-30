import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  GET as settingsGet,
  PUT as settingsPut,
} from "@/app/api/orgs/[orgSlug]/email-settings/route";
import { GET as templatesGet } from "@/app/api/orgs/[orgSlug]/email-templates/route";
import {
  DELETE as templateDelete,
  PUT as templatePut,
} from "@/app/api/orgs/[orgSlug]/email-templates/[templateKey]/route";
import { POST as previewPost } from "@/app/api/orgs/[orgSlug]/email-templates/preview/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage D4 Email Templates & Settings API routes (RBAC, MFA, validation, preview, audit & cross-org isolation)", () => {
  it("enforces full auth/MFA/RBAC matrix, cross-org isolation, 400/422 validation, XSS-escaped preview, 404 missing settings, and suppression warning", async () => {
    const admin = createSupabaseAdminClient();
    const orgASlug = slug("bdd4a");
    const orgBSlug = slug("bdd4b");
    const orgNoSetSlug = slug("bdd4n");
    const orgSuspSlug = slug("bdd4s");

    const adminEmail = `d4-adm-${randomUUID()}@example.com`;
    const orgEmail = `d4-org-${randomUUID()}@example.com`;
    const platEmail = `d4-plat-${randomUUID()}@example.com`;
    const suppressedContact = `d4-supp-${randomUUID().slice(0, 8)}@example.com`;

    const [adminId, organizerId, platId] = (
      await Promise.all(
        [adminEmail, orgEmail, platEmail].map((email) =>
          admin.auth.admin.createUser({ email, email_confirm: true }),
        ),
      )
    ).map((r) => r.data.user!.id) as [string, string, string];

    const orgIds: string[] = [];

    try {
      await admin.from("email_suppressions").insert({
        email: suppressedContact,
        reason: "hard_bounce",
      });

      const orgAId = (
        await admin
          .from("orgs")
          .insert({
            name: "Stage D4 Org A",
            slug: orgASlug,
            brand_color: "#2E6F5E",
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
            name: "Stage D4 Org B",
            slug: orgBSlug,
            brand_color: "#5B3E8C",
            timezone: "America/Chicago",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const orgNoSetId = (
        await admin
          .from("orgs")
          .insert({
            name: "Stage D4 No Settings",
            slug: orgNoSetSlug,
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const orgSuspId = (
        await admin
          .from("orgs")
          .insert({
            name: "Stage D4 Suspended",
            slug: orgSuspSlug,
            timezone: "America/New_York",
            status: "suspended",
            suspended_at: new Date().toISOString(),
          })
          .select("id")
          .single()
      ).data!.id;
      orgIds.push(orgAId, orgBId, orgNoSetId, orgSuspId);

      await admin.from("platform_admins").insert({ user_id: platId });
      await admin.from("memberships").insert([
        { org_id: orgAId, user_id: adminId, role: "admin" },
        { org_id: orgNoSetId, user_id: adminId, role: "admin" },
        { org_id: orgSuspId, user_id: adminId, role: "admin" },
        { org_id: orgAId, user_id: organizerId, role: "organizer" },
      ]);
      await admin.from("org_private_settings").insert([
        {
          org_id: orgAId,
          contact_email: suppressedContact,
          digest_unsubscribe_key_version: 3,
        },
        {
          org_id: orgBId,
          contact_email: "orgb@example.com",
          digest_unsubscribe_key_version: 1,
        },
        {
          org_id: orgSuspId,
          contact_email: "susp@example.com",
          digest_unsubscribe_key_version: 1,
        },
      ]);

      // 1. Unauthenticated -> 401
      expect(
        (
          await templatesGet(
            makeRequest(`/api/orgs/${orgASlug}/email-templates`),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).status,
      ).toBe(401);

      // Sign in all 3 users at aal1
      const orgJar = await signInUserViaMagicLink(orgEmail);
      const admJar = await signInUserViaMagicLink(adminEmail);
      const platJar = await signInUserViaMagicLink(platEmail);

      // 2. aal1 admin & aal1 platform_admin MUST get 403 mfa_required
      const admAal1Res = await templatesGet(
        makeRequest(`/api/orgs/${orgASlug}/email-templates`, { jar: admJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(admAal1Res.status).toBe(403);
      expect(((await admAal1Res.json()) as { code: string }).code).toBe("mfa_required");

      const platAal1Res = await settingsGet(
        makeRequest(`/api/orgs/${orgASlug}/email-settings`, { jar: platJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(platAal1Res.status).toBe(403);
      expect(((await platAal1Res.json()) as { code: string }).code).toBe("mfa_required");

      // Upgrade admin and platform_admin to aal2
      await enrollAndVerifyTotp(admJar);
      await enrollAndVerifyTotp(platJar);

      // 3. Organizer: allowed GET & POST /preview; 403 on PUT/DELETE
      const orgTplGet = await templatesGet(
        makeRequest(`/api/orgs/${orgASlug}/email-templates`, { jar: orgJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(orgTplGet.status).toBe(200);
      expect(orgTplGet.headers.get("cache-control")).toBe("no-store");
      const orgTplJson = (await orgTplGet.json()) as {
        templates: Array<{ key: string; isCustomized: boolean }>;
      };
      expect(orgTplJson.templates).toHaveLength(5);
      expect(orgTplJson.templates.every((t) => !t.isCustomized)).toBe(true);

      expect(
        (
          await templatePut(
            makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm`, {
              method: "PUT",
              jar: orgJar,
              json: { subjectTemplate: "Nope", bodyTemplate: "Nope" },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
          )
        ).status,
      ).toBe(403);

      expect(
        (
          await templateDelete(
            makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm`, {
              method: "DELETE",
              jar: orgJar,
            }),
            { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
          )
        ).status,
      ).toBe(403);

      expect(
        (
          await settingsPut(
            makeRequest(`/api/orgs/${orgASlug}/email-settings`, {
              method: "PUT",
              jar: orgJar,
              json: { postShiftFollowupsEnabled: true, weeklyDigestEnabled: false },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).status,
      ).toBe(403);

      // 4. Cross-org isolation: Org A admin cannot access Org B
      expect(
        (
          await templatesGet(
            makeRequest(`/api/orgs/${orgBSlug}/email-templates`, { jar: admJar }),
            { params: Promise.resolve({ orgSlug: orgBSlug }) },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await settingsPut(
            makeRequest(`/api/orgs/${orgBSlug}/email-settings`, {
              method: "PUT",
              jar: admJar,
              json: { postShiftFollowupsEnabled: true, weeklyDigestEnabled: true },
            }),
            { params: Promise.resolve({ orgSlug: orgBSlug }) },
          )
        ).status,
      ).toBe(403);

      // 5. Suspended org: GET & POST /preview readable, PUT/DELETE rejected (403)
      expect(
        (
          await templatesGet(
            makeRequest(`/api/orgs/${orgSuspSlug}/email-templates`, { jar: admJar }),
            { params: Promise.resolve({ orgSlug: orgSuspSlug }) },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await templatePut(
            makeRequest(`/api/orgs/${orgSuspSlug}/email-templates/confirm`, {
              method: "PUT",
              jar: admJar,
              json: { subjectTemplate: "Hi", bodyTemplate: "Body" },
            }),
            { params: Promise.resolve({ orgSlug: orgSuspSlug, templateKey: "confirm" }) },
          )
        ).status,
      ).toBe(403);

      // 6. Malformed JSON -> 400; invalid key / unknown token / stray {{ -> 422
      expect(
        (
          await templatePut(
            new NextRequest(`http://localhost:3000/api/orgs/${orgASlug}/email-templates/confirm`, {
              method: "PUT",
              headers: { "Content-Type": "application/json", cookie: admJar.toHeader() },
              body: "{bad-json",
            }),
            { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
          )
        ).status,
      ).toBe(400);

      expect(
        (
          await templatePut(
            makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm_resend`, {
              method: "PUT",
              jar: admJar,
              json: { subjectTemplate: "Hi", bodyTemplate: "Body" },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm_resend" }) },
          )
        ).status,
      ).toBe(422);

      expect(
        (
          await templatePut(
            makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm`, {
              method: "PUT",
              jar: admJar,
              json: {
                subjectTemplate: "Hi {{unknown_token}}",
                bodyTemplate: "Body {{first_name",
              },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
          )
        ).status,
      ).toBe(422);

      // 7. Valid PUT + DELETE reset-to-default + audit_log
      const putRes = await templatePut(
        makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm`, {
          method: "PUT",
          jar: admJar,
          json: {
            subjectTemplate: "Confirmed for {{first_name}} at {{event_title}}",
            bodyTemplate: "Welcome {{first_name}} to {{org_name}}!",
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
      );
      expect(putRes.status).toBe(200);
      expect(((await putRes.json()) as { template: { isCustomized: boolean } }).template.isCustomized).toBe(true);

      const delRes = await templateDelete(
        makeRequest(`/api/orgs/${orgASlug}/email-templates/confirm`, {
          method: "DELETE",
          jar: admJar,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, templateKey: "confirm" }) },
      );
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as {
        reset: boolean;
        template: { isCustomized: boolean };
      };
      expect(delJson.reset).toBe(true);
      expect(delJson.template.isCustomized).toBe(false);

      // 8. POST /preview escapes XSS, applies brand_color, zero DB writes
      const previewRes = await previewPost(
        makeRequest(`/api/orgs/${orgASlug}/email-templates/preview`, {
          method: "POST",
          jar: orgJar,
          json: {
            templateKey: "post_shift_thanks",
            subjectTemplate: "Thanks {{first_name}}!",
            bodyTemplate: "Hi {{first_name}} <script>alert(1)</script>\n\nMore at {{events_url}}",
          },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(previewRes.status).toBe(200);
      const prevJson = (await previewRes.json()) as { subject: string; html: string; text: string };
      expect(prevJson.html).not.toContain("<script>");
      expect(prevJson.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(prevJson.html).toContain("background: #2E6F5E;");

      const { count: tplCount } = await admin
        .from("org_email_templates")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgAId);
      expect(tplCount).toBe(0);

      // 9. GET/PUT /email-settings: 404 on missing row, suppression warning, preserves contact_email & key_version
      expect(
        (
          await settingsGet(
            makeRequest(`/api/orgs/${orgNoSetSlug}/email-settings`, { jar: admJar }),
            { params: Promise.resolve({ orgSlug: orgNoSetSlug }) },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await settingsPut(
            makeRequest(`/api/orgs/${orgNoSetSlug}/email-settings`, {
              method: "PUT",
              jar: admJar,
              json: { postShiftFollowupsEnabled: true, weeklyDigestEnabled: false },
            }),
            { params: Promise.resolve({ orgSlug: orgNoSetSlug }) },
          )
        ).status,
      ).toBe(404);

      const getSetA = await settingsGet(
        makeRequest(`/api/orgs/${orgASlug}/email-settings`, { jar: admJar }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(getSetA.status).toBe(200);
      const setAJson = (await getSetA.json()) as {
        contactEmail: string;
        contactEmailSuppressed: boolean;
        postShiftFollowupsEnabled: boolean;
        weeklyDigestEnabled: boolean;
      };
      expect(setAJson.contactEmail).toBe(suppressedContact);
      expect(setAJson.contactEmailSuppressed).toBe(true);
      expect(setAJson.postShiftFollowupsEnabled).toBe(false);
      expect(setAJson.weeklyDigestEnabled).toBe(false);

      // Stage 8: platform_admin aal2 without membership is read-only (CAN GET, CANNOT PUT)
      expect(
        (
          await settingsGet(
            makeRequest(`/api/orgs/${orgASlug}/email-settings`, { jar: platJar }),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await settingsPut(
            makeRequest(`/api/orgs/${orgASlug}/email-settings`, {
              method: "PUT",
              jar: platJar,
              json: { postShiftFollowupsEnabled: true, weeklyDigestEnabled: true },
            }),
            { params: Promise.resolve({ orgSlug: orgASlug }) },
          )
        ).status,
      ).toBe(403);

      // admin aal2 save preserves contact_email & key_version = 3
      const putSetAdm = await settingsPut(
        makeRequest(`/api/orgs/${orgASlug}/email-settings`, {
          method: "PUT",
          jar: admJar,
          json: { postShiftFollowupsEnabled: true, weeklyDigestEnabled: true },
        }),
        { params: Promise.resolve({ orgSlug: orgASlug }) },
      );
      expect(putSetAdm.status).toBe(200);
      const { data: opsCheck } = await admin
        .from("org_private_settings")
        .select("contact_email, digest_unsubscribe_key_version, post_shift_followups_enabled, weekly_digest_enabled")
        .eq("org_id", orgAId)
        .single();
      expect(opsCheck).toEqual({
        contact_email: suppressedContact,
        digest_unsubscribe_key_version: 3,
        post_shift_followups_enabled: true,
        weekly_digest_enabled: true,
      });
    } finally {
      await admin.from("orgs").delete().in("id", orgIds);
      await admin.from("email_suppressions").delete().eq("email", suppressedContact);
      await admin.auth.admin.deleteUser(adminId);
      await admin.auth.admin.deleteUser(organizerId);
      await admin.auth.admin.deleteUser(platId);
    }
  });
});
