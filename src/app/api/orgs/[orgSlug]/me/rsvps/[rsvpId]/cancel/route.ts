import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireSupporterOrMember } from "@/lib/auth/guards";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import {
  preallocateManageTokens,
  schedulePendingWaitlistPromotionDrains,
} from "@/lib/events/waitlist-promotion";
import { logger } from "@/lib/logger";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; rsvpId: string }>;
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
  const { orgSlug, rsvpId } = await context.params;
  const guard = await requireSupporterOrMember(request, { orgSlug });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (guard.org.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "This workspace is currently suspended and read-only.",
          code: "org_suspended",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  if (!guard.personAccount) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "No supporter profile is linked to your account in this workspace.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  if (!uuidSchema.safeParse(rsvpId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid RSVP ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const preallocatedTokens = preallocateManageTokens(1);
  const { data, error } = await admin.rpc("cancel_supporter_rsvp_from_portal", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_rsvp_id: rsvpId,
    p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
  });

  if (error || !data || data.length === 0) {
    logger.error("Portal RSVP cancel RPC error", {
      route: "POST /api/orgs/[orgSlug]/me/rsvps/[rsvpId]/cancel",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "That shift signup could not be found.", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "P0001") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "This shift signup can no longer be canceled.",
            code: "rsvp_not_cancellable",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "You don't have permission to cancel this shift signup.",
            code: "forbidden",
          },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Something went wrong while canceling your shift. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const row = data[0]!;
  if (row.outbox_id) {
    await scheduleOutboxDrain(row.outbox_id);
  }
  await schedulePendingWaitlistPromotionDrains(guard.org.id);

  return guard.applyCookies(
    NextResponse.json(
      {
        ok: true,
        outcome: row.outcome,
        cancelled_rsvp_id: row.cancelled_rsvp_id,
        outbox_id: row.outbox_id,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
