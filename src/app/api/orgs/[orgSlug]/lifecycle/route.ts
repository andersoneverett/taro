import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

const lifecycleSchema = z
  .object({
    target_state: z.enum(["active", "paused", "deleted"]),
    typed_slug: z.string().trim().max(80).optional(),
  })
  .strict();

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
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

  const parsed = lifecycleSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Invalid lifecycle request."),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("transition_workspace_lifecycle", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_target_state: parsed.data.target_state,
    p_typed_slug: parsed.data.typed_slug,
  });

  if (error || !data) {
    logger.error("transition_workspace_lifecycle RPC failed", {
      route: "POST /api/orgs/[orgSlug]/lifecycle",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    if (error?.message?.includes("typed_slug_mismatch")) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Please type the exact workspace handle to confirm deletion.",
            code: "typed_slug_mismatch",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Admin MFA is required to change workspace lifecycle.", code: "forbidden" },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not update workspace status right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 200, headers: NO_STORE }),
  );
}
