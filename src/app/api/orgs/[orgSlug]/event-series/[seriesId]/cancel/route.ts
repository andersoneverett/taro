import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { scheduleOutboxBatchDrain } from "@/lib/email/schedule-outbox-drain";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { cancelEventSeriesSchema } from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string; seriesId: string }>;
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
  const { orgSlug, seriesId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(seriesId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid event series ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let body: unknown = {};
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    try {
      body = JSON.parse(rawText);
    } catch {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please send a valid JSON request body.", code: "validation_error" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
  }

  const parsed = cancelEventSeriesSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Invalid cancel request."),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("cancel_recurring_event_series", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_series_id: seriesId,
    p_include_detached: parsed.data.include_detached,
  });

  if (error || !data) {
    logger.error("cancel_recurring_event_series RPC failed", {
      route: "POST /api/orgs/[orgSlug]/event-series/[seriesId]/cancel",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Event series not found.", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "You don't have permission to cancel this series.", code: "forbidden" },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Something went wrong while canceling the event series.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const result = data as {
    series_id: string;
    cancelled_events: number;
    cancelled_shifts: number;
    cancelled_rsvps: number;
    cancelled_waitlists: number;
    queued_outbox_count: number;
    series_status: string;
  };

  if (result.queued_outbox_count > 0) {
    await scheduleOutboxBatchDrain(Math.min(result.queued_outbox_count, 25));
  }

  return guard.applyCookies(
    NextResponse.json(result, { status: 200, headers: NO_STORE }),
  );
}
