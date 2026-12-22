import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { mapSupporterRpcError } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateMemberRoleSchema } from "@/lib/validation/org";
import { updateMemberCapabilitiesSchema } from "@/lib/validation/supporters";

const NO_STORE = { "Cache-Control": "no-store" };

interface RouteContext {
  params: Promise<{ orgSlug: string; membershipId: string }>;
}

function isLastAdminError(error: { code?: string; message?: string } | null): boolean {
  if (!error) {
    return false;
  }
  return (
    error.code === "23514" ||
    Boolean(error.message?.toLowerCase().includes("last remaining admin"))
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, membershipId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const bodyObj =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : null;

  if (!bodyObj) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid request payload" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const hasRole = "role" in bodyObj;
  const hasCap = "can_call_time" in bodyObj;

  if (!hasRole && !hasCap) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Role must be 'admin' or 'organizer'" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();

  // Capability-only update path via update_member_capabilities RPC.
  if (hasCap && !hasRole) {
    const parsedCap = updateMemberCapabilitiesSchema.safeParse(bodyObj);
    if (!parsedCap.success) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              parsedCap.error.issues[0]?.message ?? "Invalid capability input",
          },
          { status: 422, headers: NO_STORE },
        ),
      );
    }

    const { data: updatedCap, error: capErr } = await admin.rpc(
      "update_member_capabilities",
      {
        p_org_id: guard.org.id,
        p_actor_user_id: guard.auth.userId,
        p_actor_aal: guard.auth.aal ?? "aal1",
        p_membership_id: membershipId,
        p_can_call_time: parsedCap.data.can_call_time,
      },
    );

    if (capErr || !updatedCap) {
      const mapped = mapSupporterRpcError(capErr ?? {});
      return guard.applyCookies(
        NextResponse.json(
          { error: mapped.error, code: mapped.code },
          { status: mapped.status, headers: NO_STORE },
        ),
      );
    }

    return guard.applyCookies(
      NextResponse.json(
        {
          membership: {
            id: updatedCap.id,
            user_id: updatedCap.user_id,
            org_id: updatedCap.org_id,
            role: updatedCap.role,
            can_call_time: updatedCap.can_call_time,
          },
        },
        { status: 200, headers: NO_STORE },
      ),
    );
  }

  const parsedRole = updateMemberRoleSchema.safeParse(bodyObj);
  if (!parsedRole.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Role must be 'admin' or 'organizer'" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let requestedCallTime: boolean | undefined;
  if (hasCap) {
    const parsedCap = updateMemberCapabilitiesSchema.safeParse(bodyObj);
    if (!parsedCap.success) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              parsedCap.error.issues[0]?.message ?? "Invalid capability input",
          },
          { status: 422, headers: NO_STORE },
        ),
      );
    }
    if (parsedRole.data.role === "admin" && parsedCap.data.can_call_time) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "can_call_time can only be set on organizer memberships",
            code: "validation_error",
          },
          { status: 422, headers: NO_STORE },
        ),
      );
    }
    requestedCallTime = parsedCap.data.can_call_time;
  }

  const { data: existing } = await admin
    .from("memberships")
    .select("id, user_id, role, can_call_time")
    .eq("id", membershipId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Membership not found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  // Always clear can_call_time when promoting organizer -> admin to satisfy CHECK constraint.
  const { data: updated, error } = await admin
    .from("memberships")
    .update({
      role: parsedRole.data.role,
      ...(parsedRole.data.role === "admin" ? { can_call_time: false } : {}),
    })
    .eq("id", membershipId)
    .eq("org_id", guard.org.id)
    .select("id, user_id, org_id, role, can_call_time")
    .single();

  if (error) {
    if (isLastAdminError(error)) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Cannot demote the last remaining admin for this organization",
            code: "last_admin",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: error.message },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "membership.role_updated",
    targetType: "membership",
    targetId: membershipId,
    metadata: {
      previous_role: existing.role,
      new_role: parsedRole.data.role,
    },
  });

  let finalMembership = updated;
  if (parsedRole.data.role === "organizer" && requestedCallTime !== undefined) {
    const { data: updatedCap, error: capErr } = await admin.rpc(
      "update_member_capabilities",
      {
        p_org_id: guard.org.id,
        p_actor_user_id: guard.auth.userId,
        p_actor_aal: guard.auth.aal ?? "aal1",
        p_membership_id: membershipId,
        p_can_call_time: requestedCallTime,
      },
    );
    if (capErr || !updatedCap) {
      const mapped = mapSupporterRpcError(capErr ?? {});
      return guard.applyCookies(
        NextResponse.json(
          { error: mapped.error, code: mapped.code },
          { status: mapped.status, headers: NO_STORE },
        ),
      );
    }
    finalMembership = {
      id: updatedCap.id,
      user_id: updatedCap.user_id,
      org_id: updatedCap.org_id,
      role: updatedCap.role,
      can_call_time: updatedCap.can_call_time,
    };
  }

  return guard.applyCookies(
    NextResponse.json(
      { membership: finalMembership },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, membershipId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("memberships")
    .select("id, user_id, role")
    .eq("id", membershipId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json({ error: "Membership not found" }, { status: 404 }),
    );
  }

  const { error } = await admin
    .from("memberships")
    .delete()
    .eq("id", membershipId)
    .eq("org_id", guard.org.id);

  if (error) {
    if (isLastAdminError(error)) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Cannot remove the last remaining admin for this organization",
            code: "last_admin",
          },
          { status: 409 },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status: 500 }),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "membership.removed",
    targetType: "membership",
    targetId: membershipId,
    metadata: {
      removed_role: existing.role,
    },
  });

  return guard.applyCookies(
    NextResponse.json({ ok: true, removedMembershipId: membershipId }, { status: 200 }),
  );
}
