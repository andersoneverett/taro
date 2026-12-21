import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DELETE as memberDelete,
  PATCH as memberPatch,
} from "@/app/api/orgs/[orgSlug]/members/[membershipId]/route";
import {
  GET as membersGet,
  POST as membersPost,
} from "@/app/api/orgs/[orgSlug]/members/route";
import { PATCH as settingsPatch } from "@/app/api/orgs/[orgSlug]/settings/route";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "./helpers";

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 2 org settings, membership management, last-admin guard, and suspension read-only mode", () => {
  it("enforces admin aal2, organizer denial, last-admin 409, and suspended org read-only mode", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("teamorg");
    const adminEmail = `s2-adm-${randomUUID()}@example.com`;
    const orgEmail = `s2-org-${randomUUID()}@example.com`;
    const secondUserEmail = `s2-second-${randomUUID()}@example.com`;

    const adminUser = (
      await admin.auth.admin.createUser({ email: adminEmail, email_confirm: true })
    ).data.user!.id;
    const organizerUser = (
      await admin.auth.admin.createUser({ email: orgEmail, email_confirm: true })
    ).data.user!.id;
    const secondUser = (
      await admin.auth.admin.createUser({
        email: secondUserEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Team Management Org",
          slug: orgSlug,
          brand_color: "#5B3E8C",
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin
      .from("org_private_settings")
      .insert({ org_id: orgId, contact_email: "old@example.com" });

    const { data: memberships } = await admin
      .from("memberships")
      .insert([
        { org_id: orgId, user_id: adminUser, role: "admin" },
        { org_id: orgId, user_id: organizerUser, role: "organizer" },
      ])
      .select("id, user_id, role");

    const adminMembershipId = memberships!.find((m) => m.user_id === adminUser)!.id;

    try {
      // 1. Admin at aal1 blocked with 403 mfa_required
      const adminJar = await signInUserViaMagicLink(adminEmail);
      const aal1Settings = await settingsPatch(
        makeRequest(`/api/orgs/${orgSlug}/settings`, {
          method: "PATCH",
          jar: adminJar,
          json: {
            name: "Blocked",
            brand_color: "#5B3E8C",
            timezone: "America/New_York",
            contact_email: "new@example.com",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(aal1Settings.status).toBe(403);
      expect(((await aal1Settings.json()) as { code?: string }).code).toBe(
        "mfa_required",
      );

      // 2. Organizer blocked with 403 forbidden on settings & memberships
      const organizerJar = await signInUserViaMagicLink(orgEmail);
      const orgSettingsDeny = await settingsPatch(
        makeRequest(`/api/orgs/${orgSlug}/settings`, {
          method: "PATCH",
          jar: organizerJar,
          json: {
            name: "Nope",
            brand_color: "#5B3E8C",
            timezone: "America/New_York",
            contact_email: "nope@example.com",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(orgSettingsDeny.status).toBe(403);

      const orgMembersDeny = await membersGet(
        makeRequest(`/api/orgs/${orgSlug}/members`, {
          method: "GET",
          jar: organizerJar,
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(orgMembersDeny.status).toBe(403);

      // 3. Admin enrolls & verifies TOTP -> aal2 unlocked
      await enrollAndVerifyTotp(adminJar);

      // 4. Update org settings succeeds
      const updateRes = await settingsPatch(
        makeRequest(`/api/orgs/${orgSlug}/settings`, {
          method: "PATCH",
          jar: adminJar,
          json: {
            name: "Team Management Org Updated",
            brand_color: "#2E6F5E",
            timezone: "America/Chicago",
            contact_email: "updated@example.com",
            external_donate_url: "https://example.org/donate",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(updateRes.status).toBe(200);

      // 5. Last-admin protection returns 409 on demote & remove
      const demoteLastRes = await memberPatch(
        makeRequest(`/api/orgs/${orgSlug}/members/${adminMembershipId}`, {
          method: "PATCH",
          jar: adminJar,
          json: { role: "organizer" },
        }),
        { params: Promise.resolve({ orgSlug, membershipId: adminMembershipId }) },
      );
      expect(demoteLastRes.status).toBe(409);
      expect(((await demoteLastRes.json()) as { code?: string }).code).toBe(
        "last_admin",
      );

      const removeLastRes = await memberDelete(
        makeRequest(`/api/orgs/${orgSlug}/members/${adminMembershipId}`, {
          method: "DELETE",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug, membershipId: adminMembershipId }) },
      );
      expect(removeLastRes.status).toBe(409);

      // 6. Invite existing user -> promote -> remove succeeds
      const inviteRes = await membersPost(
        makeRequest(`/api/orgs/${orgSlug}/members`, {
          method: "POST",
          jar: adminJar,
          json: { email: secondUserEmail, role: "organizer" },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(inviteRes.status).toBe(201);
      const secondMembershipId = (
        (await inviteRes.json()) as { member: { membershipId: string } }
      ).member.membershipId;

      const promoteRes = await memberPatch(
        makeRequest(`/api/orgs/${orgSlug}/members/${secondMembershipId}`, {
          method: "PATCH",
          jar: adminJar,
          json: { role: "admin" },
        }),
        { params: Promise.resolve({ orgSlug, membershipId: secondMembershipId }) },
      );
      expect(promoteRes.status).toBe(200);

      const removeSecondRes = await memberDelete(
        makeRequest(`/api/orgs/${orgSlug}/members/${secondMembershipId}`, {
          method: "DELETE",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug, membershipId: secondMembershipId }) },
      );
      expect(removeSecondRes.status).toBe(200);

      // 7. Suspend org -> read-only GET allowed, mutations blocked with 403 org_suspended
      await admin
        .from("orgs")
        .update({ status: "suspended", suspended_at: new Date().toISOString() })
        .eq("id", orgId);

      const suspendedRead = await membersGet(
        makeRequest(`/api/orgs/${orgSlug}/members`, {
          method: "GET",
          jar: adminJar,
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(suspendedRead.status).toBe(200);

      const suspendedWrite = await settingsPatch(
        makeRequest(`/api/orgs/${orgSlug}/settings`, {
          method: "PATCH",
          jar: adminJar,
          json: {
            name: "Should Fail",
            brand_color: "#5B3E8C",
            timezone: "America/New_York",
            contact_email: "fail@example.com",
          },
        }),
        { params: Promise.resolve({ orgSlug }) },
      );
      expect(suspendedWrite.status).toBe(403);
      expect(((await suspendedWrite.json()) as { code?: string }).code).toBe(
        "org_suspended",
      );
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(secondUser);
      await admin.auth.admin.deleteUser(organizerUser);
      await admin.auth.admin.deleteUser(adminUser);
    }
  });
});
