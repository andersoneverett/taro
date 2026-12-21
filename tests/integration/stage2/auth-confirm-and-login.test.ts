import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GET as confirmGet, POST as confirmPost } from "@/app/auth/confirm/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { inviteOrAddOrgMember } from "@/lib/auth/invite";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  CookieJar,
  makeRequest,
  waitForConfirmLink,
} from "./helpers";

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage 2 scanner-safe /auth/confirm, login, and existing-user invites", () => {
  it("keeps GET /auth/confirm scanner-safe, consumes on POST, blocks unregistered signups, and handles existing-user invites", async () => {
    const admin = createSupabaseAdminClient();
    const orgA = (
      await admin
        .from("orgs")
        .insert({ name: "Stage2 Auth Org A", slug: slug("s2a"), timezone: "America/New_York" })
        .select("id")
        .single()
    ).data!.id;
    const orgB = (
      await admin
        .from("orgs")
        .insert({ name: "Stage2 Auth Org B", slug: slug("s2b"), timezone: "America/New_York" })
        .select("id")
        .single()
    ).data!.id;

    const actor = (
      await admin.auth.admin.createUser({
        email: `s2-actor-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    const invitedEmail = `s2-invite-${randomUUID()}@example.com`;
    const unregisteredEmail = `s2-unreg-${randomUUID()}@example.com`;
    let invitedUserId = "";

    try {
      // 1. Invite a NEW user -> Mailpit receives scanner-safe /auth/confirm?token_hash=...&type=invite
      const inviteAfter = new Date().toISOString();
      const firstInvite = await inviteOrAddOrgMember({
        orgId: orgA,
        email: invitedEmail,
        role: "organizer",
        actorUserId: actor,
      });
      invitedUserId = firstInvite.userId;
      expect(firstInvite.existingUser).toBe(false);

      const inviteLink = await waitForConfirmLink({
        recipientEmail: invitedEmail,
        expectedType: "invite",
        afterIso: inviteAfter,
      });

      // 2. Repeated GET /auth/confirm calls do NOT consume the token (SafeLinks/Mimecast safe)
      const get1 = await confirmGet(
        makeRequest(
          `/auth/confirm?token_hash=${encodeURIComponent(inviteLink.tokenHash)}&type=invite`,
        ),
      );
      const get2 = await confirmGet(
        makeRequest(
          `/auth/confirm?token_hash=${encodeURIComponent(inviteLink.tokenHash)}&type=invite`,
        ),
      );
      expect(get1.status).toBe(200);
      expect(get2.status).toBe(200);
      expect(get1.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(get1.headers.get("Cache-Control")).toBe("no-store");
      expect(await get1.text()).toContain("Continue to Sign In");

      // 3. POST /auth/confirm consumes the token and sets session cookies
      const jar = new CookieJar();
      const post1 = await confirmPost(
        makeRequest("/auth/confirm", {
          method: "POST",
          jar,
          form: { token_hash: inviteLink.tokenHash, type: "invite" },
        }),
      );
      jar.updateFromResponse(post1);
      expect(post1.status).toBe(303);
      expect(jar.hasCookies()).toBe(true);
      expect(post1.headers.get("Location")).toContain("/app/");

      // 4. Re-using the consumed token fails cleanly
      const replay = await confirmPost(
        makeRequest("/auth/confirm", {
          method: "POST",
          json: { token_hash: inviteLink.tokenHash, type: "invite" },
          headers: { accept: "application/json" },
        }),
      );
      expect(replay.status).toBe(400);

      // 5. Public login calls signInWithOtp({ shouldCreateUser: false }) — unregistered user NOT created
      const loginRes = await loginPost(
        makeRequest("/api/auth/login", {
          method: "POST",
          json: { email: unregisteredEmail },
        }),
      );
      expect(loginRes.status).toBe(200);

      const { data: unregLookup } = await admin.rpc("find_auth_user_id_by_email", {
        p_email: unregisteredEmail,
      });
      expect(unregLookup).toBeNull();

      // 6. Inviting an ALREADY-REGISTERED email to Org B adds membership directly & sends magic login link
      const existingInviteAfter = new Date().toISOString();
      const secondInvite = await inviteOrAddOrgMember({
        orgId: orgB,
        email: invitedEmail,
        role: "admin",
        actorUserId: actor,
      });
      expect(secondInvite.existingUser).toBe(true);
      expect(secondInvite.userId).toBe(invitedUserId);

      const magicLink = await waitForConfirmLink({
        recipientEmail: invitedEmail,
        expectedType: "magiclink",
        afterIso: existingInviteAfter,
      });
      expect(magicLink.tokenHash.length).toBeGreaterThan(10);

      // Verify both memberships exist for the single auth.users record
      const { data: memberships } = await admin
        .from("memberships")
        .select("org_id, role")
        .eq("user_id", invitedUserId);
      expect(memberships?.length).toBe(2);
    } finally {
      await admin.from("orgs").delete().in("id", [orgA, orgB]);
      if (invitedUserId) {
        await admin.auth.admin.deleteUser(invitedUserId);
      }
      await admin.auth.admin.deleteUser(actor);
    }
  });
});
