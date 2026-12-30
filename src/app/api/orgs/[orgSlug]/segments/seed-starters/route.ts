import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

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

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("seed_starter_segments_for_org", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
  });

  if (error || !data) {
    logger.error("seed_starter_segments_for_org RPC failed", {
      route: "POST /api/orgs/[orgSlug]/segments/seed-starters",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not add starter segments right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 200, headers: NO_STORE }),
  );
}
