import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  estimateBroadcastAudience,
  isBroadcastFinancialLive,
} from "@/lib/email/broadcast";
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

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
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
  const { data: broadcast, error } = await admin
    .from("broadcast_emails")
    .select(
      "id, org_id, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access",
    )
    .eq("id", broadcastId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not estimate recipients right now. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  if (!broadcast) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Broadcast not found in this workspace.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  const isFinancial = await isBroadcastFinancialLive(admin, broadcast);
  if (isFinancial && !canAccessOrgFinancials(guard.auth, guard.org.id)) {
    const membership = guard.auth.memberships.find(
      (m) => m.org.id === guard.org.id,
    );
    const needsMfa = Boolean(
      membership?.role === "organizer" &&
        membership.canCallTime &&
        guard.auth.aal !== "aal2",
    );
    return guard.applyCookies(
      NextResponse.json(
        {
          error: needsMfa
            ? "Multi-factor authentication (TOTP) is required to estimate donor broadcasts."
            : "Call Time / donor access is required to estimate this broadcast.",
          code: needsMfa ? "mfa_required" : "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  try {
    const estimate = await estimateBroadcastAudience({
      admin,
      orgId: guard.org.id,
      actorUserId: guard.auth.userId,
      actorAal: guard.auth.aal ?? "aal1",
      broadcast,
    });

    return guard.applyCookies(
      NextResponse.json(estimate, { status: 200, headers: NO_STORE }),
    );
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not estimate recipients right now. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
}
