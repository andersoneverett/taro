import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { scheduleOutboxBatchDrain } from "@/lib/email/schedule-outbox-drain";
import {
  preallocateManageTokens,
  schedulePendingWaitlistPromotionDrains,
} from "@/lib/events/waitlist-promotion";
import { logger } from "@/lib/logger";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateEventSeriesSchema } from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string; seriesId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function PATCH(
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = updateEventSeriesSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check the series update fields and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();

  // Compute exact capacity delta across future active shifts in the series before calling RPC.
  let tokenCount = 0;
  if (d.capacity !== undefined) {
    const { data: futureEvents } = await admin
      .from("events")
      .select("id, series_detached_at, shifts(capacity, status, starts_at)")
      .eq("org_id", guard.org.id)
      .eq("series_id", seriesId)
      .neq("status", "cancelled");

    const nowMs = Date.now();
    for (const ev of futureEvents ?? []) {
      if (!d.include_detached && ev.series_detached_at) {
        continue;
      }
      const shifts = Array.isArray(ev.shifts) ? ev.shifts : [];
      if (shifts.some((s) => Date.parse(s.starts_at) <= nowMs)) {
        continue;
      }
      for (const s of shifts) {
        if (s.status !== "active") {
          continue;
        }
        if (s.capacity !== null && d.capacity > s.capacity) {
          tokenCount += d.capacity - s.capacity;
        }
      }
    }
    tokenCount = Math.min(tokenCount, 50);
  }

  const preallocatedTokens = preallocateManageTokens(tokenCount);

  const { data, error } = await admin.rpc("update_recurring_event_series", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_series_id: seriesId,
    p_include_detached: d.include_detached,
    p_title: d.title,
    p_description: d.description,
    p_time_delta_minutes: d.time_delta_minutes ?? 0,
    p_new_capacity: d.capacity,
    p_waitlist_enabled: d.waitlist_enabled,
    p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
  });

  if (error || !data) {
    logger.error("update_recurring_event_series RPC failed", {
      route: "PATCH /api/orgs/[orgSlug]/event-series/[seriesId]",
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
    if (error?.message?.includes("capacity_below_active_rsvps")) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "Shift capacity cannot be lowered below the number of volunteers already signed up.",
            code: "capacity_below_active_rsvps",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "P0001") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "This event series can no longer be updated.",
            code: "series_not_editable",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "You don't have permission to update this series.", code: "forbidden" },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Something went wrong while updating the event series.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const result = data as {
    series_id: string;
    updated_events: number;
    updated_shifts: number;
    queued_outbox_count: number;
    promoted_count: number;
  };

  if (result.queued_outbox_count > 0) {
    await scheduleOutboxBatchDrain(Math.min(result.queued_outbox_count, 25));
  }
  if (result.promoted_count > 0) {
    await schedulePendingWaitlistPromotionDrains(guard.org.id);
  }

  return guard.applyCookies(
    NextResponse.json(result, { status: 200, headers: NO_STORE }),
  );
}
