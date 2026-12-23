import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgFinancialAccess, requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  mapCallingRpcError,
  populateCallSessionQueueSchema,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; sessionId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid sessionId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, sessionId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(sessionId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid sessionId" },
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

  const parsed = populateCallSessionQueueSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid queue populate input",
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
  const { data: session, error: loadErr } = await admin
    .from("call_sessions")
    .select("id, session_type")
    .eq("id", sessionId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (loadErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call session", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!session) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call session not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (session.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data, error } = await admin.rpc("populate_call_session_queue", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_session_id: session.id,
    p_segment_id: parsed.data.segment_id ?? undefined,
    p_person_ids: parsed.data.person_ids ?? undefined,
    p_limit: parsed.data.limit,
  });

  if (error || !data) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 200, headers: NO_STORE }),
  );
}
