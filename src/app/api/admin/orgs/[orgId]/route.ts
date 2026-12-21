import { NextResponse, type NextRequest } from "next/server";
import { requirePlatformAdmin, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deleteOrgSchema } from "@/lib/validation/org";

interface RouteContext {
  params: Promise<{ orgId: string }>;
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
  if (!guard.ok) {
    return guard.response;
  }

  const { orgId } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = deleteOrgSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "confirm_slug is required" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, name")
    .eq("id", orgId)
    .maybeSingle();

  if (!org) {
    return guard.applyCookies(
      NextResponse.json({ error: "Organization not found" }, { status: 404 }),
    );
  }

  if (parsed.data.confirm_slug !== org.slug) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Confirmation slug does not match this organization's slug",
          code: "slug_mismatch",
        },
        { status: 400 },
      ),
    );
  }

  // Write audit_log BEFORE deleting so the entry survives with org_id = NULL.
  await writeAuditLog({
    orgId: org.id,
    actorUserId: guard.auth.userId,
    action: "org.deleted",
    targetType: "org",
    targetId: org.id,
    metadata: {
      slug: org.slug,
      name: org.name,
    },
  });

  const { error: deleteError } = await admin
    .from("orgs")
    .delete()
    .eq("id", org.id);

  if (deleteError) {
    return guard.applyCookies(
      NextResponse.json(
        { error: deleteError.message ?? "Failed to delete organization" },
        { status: 500 },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ ok: true, deletedOrgId: org.id }, { status: 200 }),
  );
}
