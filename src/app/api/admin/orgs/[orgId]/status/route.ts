import { NextResponse, type NextRequest } from "next/server";
import { requirePlatformAdmin, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateOrgStatusSchema } from "@/lib/validation/org";

interface RouteContext {
  params: Promise<{ orgId: string }>;
}

export async function POST(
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

  const parsed = updateOrgStatusSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Status must be 'active' or 'suspended'" },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("orgs")
    .select("id, slug, status")
    .eq("id", orgId)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json({ error: "Organization not found" }, { status: 404 }),
    );
  }

  const nextStatus = parsed.data.status;
  const suspendedAt =
    nextStatus === "suspended" ? new Date().toISOString() : null;

  const { data: updated, error } = await admin
    .from("orgs")
    .update({ status: nextStatus, suspended_at: suspendedAt })
    .eq("id", orgId)
    .select("id, slug, status, suspended_at")
    .single();

  if (error || !updated) {
    return guard.applyCookies(
      NextResponse.json(
        { error: error?.message ?? "Failed to update organization status" },
        { status: 500 },
      ),
    );
  }

  await writeAuditLog({
    orgId: updated.id,
    actorUserId: guard.auth.userId,
    action: nextStatus === "suspended" ? "org.suspended" : "org.reactivated",
    targetType: "org",
    targetId: updated.id,
    metadata: {
      slug: updated.slug,
      previous_status: existing.status,
      new_status: nextStatus,
    },
  });

  return guard.applyCookies(
    NextResponse.json({ org: updated }, { status: 200 }),
  );
}
