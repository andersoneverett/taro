import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { bulkUpdateSupportersSchema } from "@/lib/validation/supporters";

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

  const parsed = bulkUpdateSupportersSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check your bulk update selection and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("bulk_update_supporters", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_ids: d.person_ids,
    p_action: d.action,
    p_tag_ids: d.tag_ids,
    p_owner_person_id: d.owner_person_id ?? undefined,
    p_next_follow_up_at: d.next_follow_up_at ?? undefined,
    p_next_follow_up_note: d.next_follow_up_note ?? undefined,
  });

  if (error || !data) {
    logger.error("bulk_update_supporters RPC failed", {
      route: "POST /api/orgs/[orgSlug]/people/bulk",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    if (error?.message?.includes("tag_limit_exceeded")) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "One or more selected supporters would exceed the 20-tag limit. No changes were applied.",
            code: "tag_limit_exceeded",
          },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "One or more selected supporters or tags could not be found in this workspace.",
            code: "not_found",
          },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "22023") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please check your bulk action details.", code: "validation_error" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not apply bulk update right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 200, headers: NO_STORE }),
  );
}
