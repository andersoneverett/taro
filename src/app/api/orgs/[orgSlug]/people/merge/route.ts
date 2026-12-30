import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  preallocateManageTokens,
  schedulePendingWaitlistPromotionDrains,
} from "@/lib/events/waitlist-promotion";
import {
  mapMergeRpcError,
  mergePeopleSchema,
  withTransientPgRetry,
} from "@/lib/people/csv-import";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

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
    allowedRoles: ["admin"],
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
        {
          error: "Please send a valid JSON request body.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = mergePeopleSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check the selected records and field overrides.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const preallocatedTokens = preallocateManageTokens(10);
  const rpcResult = await withTransientPgRetry(() =>
    admin.rpc("merge_supporter_people", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_primary_person_id: parsed.data.primary_person_id,
      p_secondary_person_id: parsed.data.secondary_person_id,
      p_field_overrides: parsed.data.field_overrides as unknown as Json,
      p_preallocated_manage_tokens: preallocatedTokens as unknown as Json,
    }),
  );

  if (rpcResult.error || !rpcResult.data) {
    const mapped = mapMergeRpcError(
      rpcResult.error ?? {},
      "POST /api/orgs/[orgSlug]/people/merge",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  await schedulePendingWaitlistPromotionDrains(guard.org.id);

  return guard.applyCookies(
    NextResponse.json(rpcResult.data, { status: 200, headers: NO_STORE }),
  );
}
