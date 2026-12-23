import { NextResponse, type NextRequest } from "next/server";
import {
  canAccessOrgFinancials,
  requireOrgFinancialAccess,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  createCallScriptSchema,
  listCallScriptsQuerySchema,
  mapCallingRpcError,
} from "@/lib/validation/calling";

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
  const parsed = listCallScriptsQuerySchema.safeParse({
    script_type: sp.get("script_type") ?? undefined,
    status: sp.get("status") ?? undefined,
  });
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid query parameters",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const { script_type: scriptType, status } = parsed.data;
  if (scriptType === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: false,
      allowPlatformAdmin: true,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);
  const admin = createSupabaseAdminClient();

  let query = admin
    .from("call_scripts")
    .select(
      "id, org_id, script_type, title, status, current_version_number, created_by, created_at, updated_at",
    )
    .eq("org_id", guard.org.id)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });

  if (scriptType) {
    query = query.eq("script_type", scriptType);
  } else if (!canFinancial) {
    query = query.neq("script_type", "call_time");
  }

  if (status !== "all") {
    query = query.eq("status", status);
  }

  const { data: scriptRows, error: scriptsErr } = await query;
  if (scriptsErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call scripts", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const scripts = scriptRows ?? [];
  const scriptIds = scripts.map((s) => s.id);
  const currentVersionByScript = new Map<
    string,
    {
      id: string;
      version_number: number;
      body: string;
      created_by: string | null;
      created_at: string;
    }
  >();

  if (scriptIds.length > 0) {
    const { data: versions, error: verErr } = await admin
      .from("call_script_versions")
      .select("id, script_id, version_number, body, created_by, created_at")
      .eq("org_id", guard.org.id)
      .in("script_id", scriptIds);

    if (verErr) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Failed to load script versions", code: "internal_error" },
          { status: 500, headers: NO_STORE },
        ),
      );
    }

    const versionTarget = new Map(
      scripts.map((s) => [s.id, s.current_version_number]),
    );
    for (const v of versions ?? []) {
      if (v.version_number === versionTarget.get(v.script_id)) {
        currentVersionByScript.set(v.script_id, {
          id: v.id,
          version_number: v.version_number,
          body: v.body,
          created_by: v.created_by,
          created_at: v.created_at,
        });
      }
    }
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        scripts: scripts.map((s) => ({
          ...s,
          current_version: currentVersionByScript.get(s.id) ?? null,
        })),
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}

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
    return withNoStore(guard.response);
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

  const parsed = createCallScriptSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid script input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (parsed.data.script_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("create_call_script", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_script_type: parsed.data.script_type,
    p_title: parsed.data.title,
    p_body: parsed.data.body,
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
    NextResponse.json(data, { status: 201, headers: NO_STORE }),
  );
}
