import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { logTouchWithFollowUpSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (!uuidSchema.safeParse(personId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid supporter ID.", code: "validation_error" },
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

  const parsed = logTouchWithFollowUpSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check the outreach touch details and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("log_supporter_touch_with_followup", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_title: parsed.data.title,
    p_notes: parsed.data.notes,
    p_occurred_on: parsed.data.occurred_on,
    p_next_follow_up_at: parsed.data.next_follow_up_at ?? undefined,
    p_next_follow_up_note: parsed.data.next_follow_up_note ?? undefined,
    p_clear_follow_up: parsed.data.clear_follow_up,
  });

  if (error || !data) {
    logger.error("log_supporter_touch_with_followup RPC failed", {
      route: "POST /api/orgs/[orgSlug]/people/[personId]/touch",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Supporter not found.", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "22023") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please check the outreach touch details.", code: "validation_error" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not log outreach touch right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 201, headers: NO_STORE }),
  );
}
