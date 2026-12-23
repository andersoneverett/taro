import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgFinancialAccess, requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { mapCallingRpcError } from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; queueItemId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid queueItemId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, queueItemId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(queueItemId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid queueItemId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing, error: loadErr } = await admin
    .from("call_queue_items")
    .select("id, session_type")
    .eq("id", queueItemId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (loadErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load queue item", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call queue item not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (existing.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data: item, error } = await admin.rpc("heartbeat_call_queue_lease", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_queue_item_id: existing.id,
  });

  if (error || !item) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ item }, { status: 200, headers: NO_STORE }),
  );
}
