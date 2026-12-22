import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import { mapSupporterRpcError } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { setPersonTagsSchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid personId");

export async function PUT(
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
        { error: "Invalid personId" },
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
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = setPersonTagsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid tag_ids input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: tagIds, error } = await admin.rpc("set_person_tags", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_tag_ids: parsed.data.tag_ids,
  });

  if (error) {
    const mapped = mapSupporterRpcError(error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { tag_ids: tagIds ?? [] },
      { status: 200, headers: NO_STORE },
    ),
  );
}
