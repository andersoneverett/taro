import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { createEventSeriesSchema } from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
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
    return withNoStore(guard.response);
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

  const parsed = createEventSeriesSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check the recurring event details and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const clientRequestId = d.client_request_id ?? randomUUID();
  const normalizedStartTime =
    d.local_start_time.length === 5
      ? `${d.local_start_time}:00`
      : d.local_start_time;

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("create_recurring_event_series", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_client_request_id: clientRequestId,
    p_event_input: {
      title: d.title,
      description: d.description,
      event_type: d.event_type,
      location_type: d.location_type,
      address_text: d.address_text,
      address_public: d.address_public,
      join_url: d.join_url,
      dial_in: d.dial_in,
      access_notes: d.access_notes,
      visibility: d.visibility,
      status: d.status,
      host_name: d.host_name,
    } as unknown as Json,
    p_recurrence_rule: d.recurrence_rule,
    p_occurrence_count: d.occurrence_count,
    p_anchor_local_date: d.anchor_local_date,
    p_local_start_time: normalizedStartTime,
    p_duration_minutes: d.duration_minutes,
    p_timezone: d.timezone,
    p_shift_template: (d.shift_template ?? []) as unknown as Json,
  });

  if (error || !data) {
    logger.error("create_recurring_event_series RPC failed", {
      route: "POST /api/orgs/[orgSlug]/event-series",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    if (error?.message?.includes("invalid_dst_time")) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "One of the recurring dates falls during a spring-forward clock change when that local time does not exist. Choose a different start time.",
            code: "invalid_dst_time",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.message?.includes("6 months")) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Recurring events cannot be scheduled more than 6 months ahead.",
            code: "horizon_exceeded",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.message?.includes("Invalid timezone")) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please choose a valid timezone.", code: "validation_error" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "22023") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Please check the recurring event details and try again.",
            code: "validation_error",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "You don't have permission to create event series.", code: "forbidden" },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Something went wrong while creating the recurring event series.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const result = data as {
    series_id: string;
    replayed: boolean;
    event_ids: string[];
    occurrence_count: number;
  };
  return guard.applyCookies(
    NextResponse.json(result, {
      status: result.replayed ? 200 : 201,
      headers: NO_STORE,
    }),
  );
}
