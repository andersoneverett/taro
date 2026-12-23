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
  updateCallScriptSchema,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; scriptId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid scriptId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, scriptId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(scriptId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid scriptId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: script, error: scriptErr } = await admin
    .from("call_scripts")
    .select(
      "id, org_id, script_type, title, status, current_version_number, created_by, created_at, updated_at",
    )
    .eq("id", scriptId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (scriptErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call script", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!script) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call script not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (script.script_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: false,
      allowPlatformAdmin: true,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data: versions, error: verErr } = await admin
    .from("call_script_versions")
    .select(
      "id, org_id, script_id, script_type, version_number, body, created_by, created_at",
    )
    .eq("script_id", script.id)
    .eq("org_id", guard.org.id)
    .order("version_number", { ascending: false });

  if (verErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load script versions", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const versionList = versions ?? [];
  const currentVersion =
    versionList.find((v) => v.version_number === script.current_version_number) ??
    versionList[0] ??
    null;

  return guard.applyCookies(
    NextResponse.json(
      { script, current_version: currentVersion, versions: versionList },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, scriptId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(scriptId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid scriptId" },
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

  const parsed = updateCallScriptSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid script update",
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
    .from("call_scripts")
    .select("id, script_type")
    .eq("id", scriptId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (loadErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call script", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call script not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (existing.script_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data, error } = await admin.rpc("update_call_script", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_script_id: existing.id,
    ...(parsed.data.title !== undefined ? { p_title: parsed.data.title } : {}),
    ...(parsed.data.body !== undefined ? { p_body: parsed.data.body } : {}),
    ...(parsed.data.status !== undefined
      ? { p_status: parsed.data.status }
      : {}),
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
