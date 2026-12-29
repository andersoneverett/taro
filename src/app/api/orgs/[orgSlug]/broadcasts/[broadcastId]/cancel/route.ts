import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import { mapBroadcastRpcError } from "@/lib/email/broadcast";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; broadcastId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid broadcast ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: broadcast, error } = await admin.rpc("cancel_broadcast_email", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_broadcast_id: broadcastId,
  });

  if (error || !broadcast) {
    const mapped = mapBroadcastRpcError(
      error ?? {},
      "POST /api/orgs/[orgSlug]/broadcasts/[broadcastId]/cancel",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ broadcast }, { status: 200, headers: NO_STORE }),
  );
}
