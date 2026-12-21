import { NextResponse, type NextRequest } from "next/server";
import { requirePlatformAdmin, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgId: string; userId: string }>;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
  if (!guard.ok) {
    return guard.response;
  }

  const { orgId, userId } = await context.params;
  const admin = createSupabaseAdminClient();

  const { data: org } = await admin
    .from("orgs")
    .select("id, slug")
    .eq("id", orgId)
    .maybeSingle();

  if (!org) {
    return guard.applyCookies(
      NextResponse.json({ error: "Organization not found" }, { status: 404 }),
    );
  }

  const { data: admins, error: adminsError } = await admin.rpc(
    "list_org_admin_accessibility",
    { p_org_id: orgId },
  );

  if (adminsError) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to verify organization admins" },
        { status: 500 },
      ),
    );
  }

  const adminRows = admins ?? [];
  const target = adminRows.find((a) => a.user_id === userId);
  if (!target) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Target user is not an admin of this organization" },
        { status: 404 },
      ),
    );
  }

  // Verify at least one active (non-banned, non-deleted) admin remains accessible.
  const activeAdmins = adminRows.filter((a) => !a.is_banned && !a.is_deleted);
  const otherActiveAdmins = activeAdmins.filter((a) => a.user_id !== userId);
  if (
    activeAdmins.length === 0 ||
    ((target.is_banned || target.is_deleted) && otherActiveAdmins.length === 0)
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Cannot reset MFA: no active, accessible admin would remain for this organization",
          code: "no_accessible_admin",
        },
        { status: 409 },
      ),
    );
  }

  const { data: factorsData, error: listFactorsError } =
    await admin.auth.admin.mfa.listFactors({ userId });

  if (listFactorsError) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to list target user MFA factors" },
        { status: 500 },
      ),
    );
  }

  const totpFactors = (factorsData?.factors ?? []).filter(
    (factor) => factor.factor_type === "totp",
  );

  let removedFactorCount = 0;
  for (const factor of totpFactors) {
    const { error: deleteError } = await admin.auth.admin.mfa.deleteFactor({
      userId,
      id: factor.id,
    });
    if (deleteError) {
      return guard.applyCookies(
        NextResponse.json(
          { error: `Failed to remove MFA factor: ${deleteError.message}` },
          { status: 500 },
        ),
      );
    }
    removedFactorCount += 1;
  }

  await writeAuditLog({
    orgId,
    actorUserId: guard.auth.userId,
    action: "admin.mfa_reset",
    targetType: "user",
    targetId: userId,
    metadata: {
      org_slug: org.slug,
      removed_factor_count: removedFactorCount,
      active_admin_count: activeAdmins.length,
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        ok: true,
        userId,
        removedFactorCount,
        activeAdminCount: activeAdmins.length,
      },
      { status: 200 },
    ),
  );
}
