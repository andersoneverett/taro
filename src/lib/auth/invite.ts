import { randomUUID } from "node:crypto";
import type { OrgRole } from "@/lib/auth/guards";
import { writeAuditLog } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";

export class InviteConflictError extends Error {
  constructor(message = "User is already a member of this organization") {
    super(message);
    this.name = "InviteConflictError";
  }
}

export class InviteQuotaExceededError extends Error {
  constructor(
    message = "Daily email sending limit reached. Please try sending this invite again tomorrow.",
  ) {
    super(message);
    this.name = "InviteQuotaExceededError";
  }
}

export interface InviteMemberResult {
  userId: string;
  membershipId: string;
  existingUser: boolean;
}

/**
 * Checks for an existing auth.users row by email before inviting:
 * - Already registered -> add memberships row directly and send a magic login link.
 * - Not registered -> inviteUserByEmail and add memberships row.
 */
export async function inviteOrAddOrgMember(params: {
  orgId: string;
  email: string;
  role: OrgRole;
  actorUserId: string;
}): Promise<InviteMemberResult> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const admin = createSupabaseAdminClient();

  const { data: existingUserId, error: lookupError } = await admin.rpc(
    "find_auth_user_id_by_email",
    { p_email: normalizedEmail },
  );
  if (lookupError) {
    throw new Error(`Failed to check existing user: ${lookupError.message}`);
  }

  // Reserve invite email quota before creating membership or dispatching invite mail.
  const quotaKey = randomUUID();
  const { data: qRes, error: qErr } = await admin.rpc(
    "reserve_email_quota_for_outbox",
    {
      p_org_id: params.orgId,
      p_outbox_id: quotaKey,
      p_email_class: "invite",
    },
  );
  if (qErr || (qRes as { allowed?: boolean } | null)?.allowed !== true) {
    throw new InviteQuotaExceededError();
  }

  let userId: string;
  let existingUser = false;
  let membershipId: string;

  if (existingUserId) {
    existingUser = true;
    userId = existingUserId;

    const { data: existingMembership } = await admin
      .from("memberships")
      .select("id")
      .eq("org_id", params.orgId)
      .eq("user_id", userId)
      .maybeSingle();

    if (existingMembership) {
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: quotaKey,
        p_outcome: "released",
      });
      throw new InviteConflictError();
    }

    const { data: membershipRow, error: insertError } = await admin
      .from("memberships")
      .insert({
        org_id: params.orgId,
        user_id: userId,
        role: params.role,
      })
      .select("id")
      .single();

    if (insertError || !membershipRow) {
      await admin.rpc("finalize_email_quota_reservation", {
        p_outbox_id: quotaKey,
        p_outcome: "released",
      });
      if (insertError?.code === "23505") {
        throw new InviteConflictError();
      }
      throw new Error(
        `Failed to create membership: ${insertError?.message ?? "unknown"}`,
      );
    }
    membershipId = membershipRow.id;

    // Send a magic login link to the existing user without mutating caller cookies.
    const anon = createSupabaseEphemeralAnonClient();
    const { error: otpError } = await anon.auth.signInWithOtp({
      email: normalizedEmail,
      options: { shouldCreateUser: false },
    });
    await admin.rpc("finalize_email_quota_reservation", {
      p_outbox_id: quotaKey,
      p_outcome: otpError ? "unknown" : "sent",
    });
    if (otpError) {
      throw new Error(`Membership added, but failed to send login link: ${otpError.message}`);
    }
  } else {
    const { data: inviteData, error: inviteError } =
      await admin.auth.admin.inviteUserByEmail(normalizedEmail);

    await admin.rpc("finalize_email_quota_reservation", {
      p_outbox_id: quotaKey,
      p_outcome: inviteError || !inviteData.user ? "unknown" : "sent",
    });
    if (inviteError || !inviteData.user) {
      throw new Error(
        `Failed to invite user: ${inviteError?.message ?? "unknown"}`,
      );
    }
    userId = inviteData.user.id;

    const { data: membershipRow, error: insertError } = await admin
      .from("memberships")
      .insert({
        org_id: params.orgId,
        user_id: userId,
        role: params.role,
      })
      .select("id")
      .single();

    if (insertError || !membershipRow) {
      if (insertError?.code === "23505") {
        throw new InviteConflictError();
      }
      throw new Error(
        `User invited, but failed to create membership: ${insertError?.message ?? "unknown"}`,
      );
    }
    membershipId = membershipRow.id;
  }

  await writeAuditLog({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: "membership.invited",
    targetType: "membership",
    targetId: membershipId,
    metadata: {
      role: params.role,
      existing_user: existingUser,
    },
  });

  return { userId, membershipId, existingUser };
}
