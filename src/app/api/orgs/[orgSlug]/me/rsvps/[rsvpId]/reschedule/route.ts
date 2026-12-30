import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireSupporterOrMember } from "@/lib/auth/guards";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import { getServerEnv } from "@/lib/env";
import {
  preallocateManageTokens,
  schedulePendingWaitlistPromotionDrains,
} from "@/lib/events/waitlist-promotion";
import { logger } from "@/lib/logger";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

interface RouteContext {
  params: Promise<{ orgSlug: string; rsvpId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();
const rescheduleBodySchema = z
  .object({
    target_shift_id: z
      .string({ message: "Please select a shift to switch to." })
      .uuid("Please select a valid shift to switch to."),
  })
  .strict();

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Please send a valid JSON request body.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = rescheduleBodySchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please select a valid shift to switch to.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const manageTokenId = randomUUID();
  const manageToken = deriveVersionedToken({
    purpose: "manage",
    keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
    rowId: manageTokenId,
    secrets: env.tokenSecrets,
  });

  const admin = createSupabaseAdminClient();
  const preallocatedTokens = preallocateManageTokens(1);
  const { data, error } = await admin.rpc(
    "reschedule_supporter_rsvp_from_portal",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_rsvp_id: rsvpId,
      p_target_shift_id: parsed.data.target_shift_id,
      p_manage_token_id: manageTokenId,
      p_manage_hash: manageToken.tokenHash,
      p_manage_key_ver: manageToken.keyVersion,
      p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
    },
  );

  if (error || !data || data.length === 0) {
    logger.error("Portal RSVP reschedule RPC error", {
      route: "POST /api/orgs/[orgSlug]/me/rsvps/[rsvpId]/reschedule",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    if (error?.code === "P0001") {
      if (error.message?.includes("shift_waitlist_active")) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "A waitlist is currently active for that shift, so you cannot switch into it directly.",
              code: "shift_waitlist_active",
            },
            { status: 409, headers: NO_STORE },
          ),
        );
      }
      if (error.message?.includes("already_rsvped_target_shift")) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error: "You are already signed up for that shift.",
              code: "already_rsvped_target_shift",
            },
            { status: 409, headers: NO_STORE },
          ),
        );
      }
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "This shift signup can no longer be rescheduled.",
            code: "rsvp_not_reschedulable",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "The selected shift or signup could not be found.",
            code: "not_found",
          },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "22023") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Please choose a different available shift.",
            code: "validation_error",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "You don't have permission to reschedule this shift signup.",
            code: "forbidden",
          },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Something went wrong while switching your shift. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const row = data[0]!;
  if (row.outcome === "shift_full") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "That shift is currently full. Please choose another available shift.",
          code: "shift_full",
        },
        { status: 409, headers: NO_STORE },
      ),
    );
  }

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
        new_rsvp_id: row.new_rsvp_id,
        outbox_id: row.outbox_id,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
