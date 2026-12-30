import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string; hostId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId, hostId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (
    !uuidSchema.safeParse(eventId).success ||
    !uuidSchema.safeParse(hostId).success
  ) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide valid event and host IDs.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: hostRow } = await admin
    .from("event_hosts")
    .select("id")
    .eq("id", hostId)
    .eq("event_id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!hostRow) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Host link not found.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  const { data, error } = await admin.rpc("revoke_event_host", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_host_id: hostId,
  });

  if (error || !data) {
    logger.error("revoke_event_host RPC failed", {
      route: "DELETE /api/orgs/[orgSlug]/events/[eventId]/hosts/[hostId]",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not revoke host link right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ host: data }, { status: 200, headers: NO_STORE }),
  );
}
