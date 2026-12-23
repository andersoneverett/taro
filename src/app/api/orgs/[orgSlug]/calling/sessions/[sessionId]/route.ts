import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  mapCallingRpcError,
  updateCallSessionSchema,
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

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, sessionId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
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

  const admin = createSupabaseAdminClient();
  const { data: session, error: sessionErr } = await admin
    .from("call_sessions")
    .select(
      "id, org_id, session_type, title, script_id, source_segment_id, target_event_id, status, max_attempts, created_by, created_at, updated_at, closed_at",
    )
    .eq("id", sessionId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (sessionErr) {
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
      requireActiveOrg: false,
      allowPlatformAdmin: true,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const summaryPromise = admin.rpc("get_call_session_summary", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_session_id: session.id,
  });

  const scriptPromise = session.script_id
    ? admin
        .from("call_scripts")
        .select(
          "id, org_id, script_type, title, status, current_version_number, created_by, created_at, updated_at",
        )
        .eq("id", session.script_id)
        .eq("org_id", guard.org.id)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });

  const [summaryRes, scriptRes] = await Promise.all([
    summaryPromise,
    scriptPromise,
  ]);

  if (summaryRes.error) {
    const mapped = mapCallingRpcError(summaryRes.error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  let scriptPayload: Record<string, unknown> | null = null;
  if (scriptRes.data) {
    const { data: currentVersion } = await admin
      .from("call_script_versions")
      .select("id, version_number, body, created_by, created_at")
      .eq("script_id", scriptRes.data.id)
      .eq("org_id", guard.org.id)
      .eq("version_number", scriptRes.data.current_version_number)
      .maybeSingle();

    scriptPayload = {
      ...scriptRes.data,
      current_version: currentVersion ?? null,
    };
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        session,
        summary: summaryRes.data,
        script: scriptPayload,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function PATCH(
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

  const parsed = updateCallSessionSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid session update",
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
  const { data: existing, error: loadErr } = await admin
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
  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call session not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (existing.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data: session, error } = await admin.rpc("update_call_session", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_session_id: existing.id,
    ...(parsed.data.title !== undefined ? { p_title: parsed.data.title } : {}),
    ...(parsed.data.script_id !== undefined
      ? { p_script_id: parsed.data.script_id ?? undefined }
      : {}),
    ...(parsed.data.status !== undefined
      ? { p_status: parsed.data.status }
      : {}),
    ...(parsed.data.max_attempts !== undefined
      ? { p_max_attempts: parsed.data.max_attempts }
      : {}),
  });

  if (error || !session) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ session }, { status: 200, headers: NO_STORE }),
  );
}
