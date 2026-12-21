import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateMemberRoleSchema } from "@/lib/validation/org";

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
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = updateMemberRoleSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Role must be 'admin' or 'organizer'" },
        { status: 400 },
      ),
    );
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

  const { data: updated, error } = await admin
    .from("memberships")
    .update({ role: parsed.data.role })
    .eq("id", membershipId)
    .eq("org_id", guard.org.id)
    .select("id, user_id, org_id, role")
    .single();

  if (error) {
    if (isLastAdminError(error)) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Cannot demote the last remaining admin for this organization",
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
    action: "membership.role_updated",
    targetType: "membership",
    targetId: membershipId,
    metadata: {
      previous_role: existing.role,
      new_role: parsed.data.role,
    },
  });

  return guard.applyCookies(
    NextResponse.json({ membership: updated }, { status: 200 }),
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
