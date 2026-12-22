import { NextResponse, type NextRequest } from "next/server";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { mapSupporterRpcError } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { createSavedSegmentSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: segments, error } = await admin.rpc(
    "list_saved_segments_with_counts",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
    },
  );

  if (error) {
    const mapped = mapSupporterRpcError(error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { segments: segments ?? [] },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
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

  const parsed = createSavedSegmentSchema.safeParse(body);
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

  if (parsed.data.filter_spec.activity_type === "donation_pledge") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const admin = createSupabaseAdminClient();
  const { data: segment, error } = await admin.rpc("create_saved_segment", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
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
    NextResponse.json({ segment }, { status: 201, headers: NO_STORE }),
  );
}
