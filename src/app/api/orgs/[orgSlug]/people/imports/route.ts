import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { listImportsQuerySchema } from "@/lib/people/csv-import";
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
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  const sp = request.nextUrl.searchParams;
  const parsed = listImportsQuerySchema.safeParse({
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
  const { data, error } = await admin
    .from("people_imports")
    .select(
      "id, org_id, created_by_user_id, idempotency_key, filename, conflict_mode, default_source_code, applied_tag_ids, total_rows, created_count, merged_count, skipped_count, error_count, row_errors, created_at",
    )
    .eq("org_id", guard.org.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(parsed.data.limit);

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not load import history. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { imports: data ?? [] },
      { status: 200, headers: NO_STORE },
    ),
  );
}
