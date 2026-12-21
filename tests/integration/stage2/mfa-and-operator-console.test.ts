import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { POST as resetMfaPost } from "@/app/api/admin/orgs/[orgId]/admins/[userId]/reset-mfa/route";
import { DELETE as deleteOrgDelete } from "@/app/api/admin/orgs/[orgId]/route";
import { POST as statusPost } from "@/app/api/admin/orgs/[orgId]/status/route";
import { GET as listOrgsGet, POST as createOrgPost } from "@/app/api/admin/orgs/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "./helpers";

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 2 MFA enforcement & /admin operator console", () => {
  it("enforces aal2 for platform_admin and supports org create, validation, suspend, MFA reset, and typed-slug delete", async () => {
    const admin = createSupabaseAdminClient();
    const opEmail = `s2-op-${randomUUID()}@example.com`;
    const orgAdminEmail = `s2-orgadm-${randomUUID()}@example.com`;

    const opUser = (
      await admin.auth.admin.createUser({ email: opEmail, email_confirm: true })
    ).data.user!.id;
    await admin.from("platform_admins").insert({ user_id: opUser });

    const orgAdminUser = (
      await admin.auth.admin.createUser({
        email: orgAdminEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    let createdOrgId = "";
    const orgSlug = slug("oporg");

    try {
      // 1. Operator signs in at aal1 -> MUST be blocked with mfa_required
      const opJar = await signInUserViaMagicLink(opEmail);
      const aal1Res = await listOrgsGet(
        makeRequest("/api/admin/orgs", { method: "GET", jar: opJar }),
      );
      expect(aal1Res.status).toBe(403);
      expect(((await aal1Res.json()) as { code?: string }).code).toBe("mfa_required");

      // 2. Enroll & verify TOTP -> upgrades session cookies to aal2
      await enrollAndVerifyTotp(opJar);

      const aal2List = await listOrgsGet(
        makeRequest("/api/admin/orgs", { method: "GET", jar: opJar }),
      );
      expect(aal2List.status).toBe(200);

      // 3. Rejects reserved slug, bad hex brand_color, and invalid IANA timezone
      const badSlugRes = await createOrgPost(
        makeRequest("/api/admin/orgs", {
          method: "POST",
          jar: opJar,
          json: {
            name: "Bad Slug",
            slug: "admin",
            brand_color: "#5B3E8C",
            timezone: "America/New_York",
            contact_email: "c@example.com",
            first_admin_email: orgAdminEmail,
          },
        }),
      );
      expect(badSlugRes.status).toBe(400);

      const badColorRes = await createOrgPost(
        makeRequest("/api/admin/orgs", {
          method: "POST",
          jar: opJar,
          json: {
            name: "Bad Color",
            slug: slug("badc"),
            brand_color: "nothex",
            timezone: "America/New_York",
            contact_email: "c@example.com",
            first_admin_email: orgAdminEmail,
          },
        }),
      );
      expect(badColorRes.status).toBe(400);

      const badTzRes = await createOrgPost(
        makeRequest("/api/admin/orgs", {
          method: "POST",
          jar: opJar,
          json: {
            name: "Bad TZ",
            slug: slug("badtz"),
            brand_color: "#5B3E8C",
            timezone: "Mars/Phobos",
            contact_email: "c@example.com",
            first_admin_email: orgAdminEmail,
          },
        }),
      );
      expect(badTzRes.status).toBe(400);

      // 4. Create org + assign existing orgAdminUser as first admin
      const createRes = await createOrgPost(
        makeRequest("/api/admin/orgs", {
          method: "POST",
          jar: opJar,
          json: {
            name: "Operator Test Org",
            slug: orgSlug,
            brand_color: "#2E6F5E",
            timezone: "America/New_York",
            contact_email: "contact@example.com",
            first_admin_email: orgAdminEmail,
          },
        }),
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        org: { id: string; slug: string };
        firstAdmin: { userId: string; existingUser: boolean };
      };
      createdOrgId = created.org.id;
      expect(created.firstAdmin.existingUser).toBe(true);
      expect(created.firstAdmin.userId).toBe(orgAdminUser);

      // 5. Suspend and reactivate org
      const suspendRes = await statusPost(
        makeRequest(`/api/admin/orgs/${createdOrgId}/status`, {
          method: "POST",
          jar: opJar,
          json: { status: "suspended" },
        }),
        { params: Promise.resolve({ orgId: createdOrgId }) },
      );
      expect(suspendRes.status).toBe(200);
      expect(((await suspendRes.json()) as { org: { status: string } }).org.status).toBe(
        "suspended",
      );

      const reactivateRes = await statusPost(
        makeRequest(`/api/admin/orgs/${createdOrgId}/status`, {
          method: "POST",
          jar: opJar,
          json: { status: "active" },
        }),
        { params: Promise.resolve({ orgId: createdOrgId }) },
      );
      expect(reactivateRes.status).toBe(200);

      // 6. Enroll TOTP on org admin, then reset via operator endpoint -> audited + factor deleted
      const orgAdminJar = await signInUserViaMagicLink(orgAdminEmail);
      await enrollAndVerifyTotp(orgAdminJar);

      const resetRes = await resetMfaPost(
        makeRequest(
          `/api/admin/orgs/${createdOrgId}/admins/${orgAdminUser}/reset-mfa`,
          { method: "POST", jar: opJar },
        ),
        { params: Promise.resolve({ orgId: createdOrgId, userId: orgAdminUser }) },
      );
      expect(resetRes.status).toBe(200);
      const resetPayload = (await resetRes.json()) as {
        removedFactorCount: number;
        activeAdminCount: number;
      };
      expect(resetPayload.removedFactorCount).toBe(1);
      expect(resetPayload.activeAdminCount).toBe(1);

      const { data: factorsAfter } = await admin.auth.admin.mfa.listFactors({
        userId: orgAdminUser,
      });
      expect(
        (factorsAfter?.factors ?? []).filter((f) => f.factor_type === "totp").length,
      ).toBe(0);

      const { data: mfaAudit } = await admin
        .from("audit_log")
        .select("action, target_id")
        .eq("org_id", createdOrgId)
        .eq("action", "admin.mfa_reset");
      expect(mfaAudit?.length).toBe(1);
      expect(mfaAudit![0]!.target_id).toBe(orgAdminUser);

      // 7. Delete org requires exact typed confirm_slug & preserves audit_log with org_id = NULL
      const wrongSlugRes = await deleteOrgDelete(
        makeRequest(`/api/admin/orgs/${createdOrgId}`, {
          method: "DELETE",
          jar: opJar,
          json: { confirm_slug: "wrong-slug" },
        }),
        { params: Promise.resolve({ orgId: createdOrgId }) },
      );
      expect(wrongSlugRes.status).toBe(400);

      const deleteRes = await deleteOrgDelete(
        makeRequest(`/api/admin/orgs/${createdOrgId}`, {
          method: "DELETE",
          jar: opJar,
          json: { confirm_slug: orgSlug },
        }),
        { params: Promise.resolve({ orgId: createdOrgId }) },
      );
      expect(deleteRes.status).toBe(200);

      const { data: deleteAudit } = await admin
        .from("audit_log")
        .select("org_id, action, target_id")
        .eq("target_id", createdOrgId)
        .eq("action", "org.deleted");
      expect(deleteAudit?.length).toBe(1);
      expect(deleteAudit![0]!.org_id).toBeNull();

      // Cleanup audit_log rows created by this test
      await admin.from("audit_log").delete().eq("target_id", createdOrgId);
      createdOrgId = "";
    } finally {
      if (createdOrgId) {
        await admin.from("orgs").delete().eq("id", createdOrgId);
      }
      await admin.auth.admin.deleteUser(orgAdminUser);
      await admin.auth.admin.deleteUser(opUser);
    }
  });
});
