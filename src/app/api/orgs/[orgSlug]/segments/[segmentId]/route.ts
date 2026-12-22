import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
} from "@/lib/auth/guards";
import { mapSupporterRpcError } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateSavedSegmentSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; segmentId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid segmentId");

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, segmentId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (!uuidSchema.safeParse(segmentId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid segmentId" },
        { status: 400, headers: NO_STORE },
      ),
    );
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

  const parsed = updateSavedSegmentSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid segment input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("saved_segments")
    .select("id, requires_financial_access, filter_spec")
    .eq("id", segmentId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Saved segment not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (
    existing.requires_financial_access ||
    parsed.data.filter_spec.activity_type === "donation_pledge"
  ) {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const { data: segment, error } = await admin.rpc("update_saved_segment", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_segment_id: segmentId,
    p_name: parsed.data.name,
    p_description: parsed.data.description,
    p_filter_spec: parsed.data.filter_spec,
  });

  if (error || !segment) {
    const mapped = mapSupporterRpcError(error ?? {}, {
      conflictCode: "duplicate_segment_name",
      conflictMessage:
        "A saved segment with this name already exists in this organization",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ segment }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, segmentId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (!uuidSchema.safeParse(segmentId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid segmentId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("saved_segments")
    .select("id, requires_financial_access")
    .eq("id", segmentId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Saved segment not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (existing.requires_financial_access) {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const { data: deletedId, error } = await admin.rpc("delete_saved_segment", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_segment_id: segmentId,
  });

  if (error || !deletedId) {
    const mapped = mapSupporterRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { deleted_id: deletedId },
      { status: 200, headers: NO_STORE },
    ),
  );
}
