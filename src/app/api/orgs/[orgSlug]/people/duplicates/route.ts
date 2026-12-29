import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  listDuplicatesQuerySchema,
  mapMergeRpcError,
} from "@/lib/people/csv-import";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(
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
    return withNoStore(guard.response);
  }

  const sp = request.nextUrl.searchParams;
  const parsed = listDuplicatesQuerySchema.safeParse({
    limit: sp.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Limit must be between 1 and 50."),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("find_duplicate_people", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_limit: parsed.data.limit,
  });

  if (error || !data) {
    const mapped = mapMergeRpcError(
      error ?? {},
      "GET /api/orgs/[orgSlug]/people/duplicates",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const payload =
    typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as { pairs?: unknown[] })
      : {};

  return guard.applyCookies(
    NextResponse.json(
      { pairs: Array.isArray(payload.pairs) ? payload.pairs : [] },
      { status: 200, headers: NO_STORE },
    ),
  );
}
