import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
} from "@/lib/auth/guards";
import { mapSupporterRpcError } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  FINANCIAL_EXTERNAL_ID_SYSTEMS,
  deleteExternalIdSchema,
  upsertExternalIdSchema,
} from "@/lib/validation/supporters";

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

  const parsed = upsertExternalIdSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid external ID input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (FINANCIAL_EXTERNAL_ID_SYSTEMS.has(parsed.data.system)) {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const admin = createSupabaseAdminClient();
  const { data: externalId, error } = await admin.rpc(
    "upsert_person_external_id",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_person_id: personId,
      p_system: parsed.data.system,
      p_external_id: parsed.data.external_id,
    },
  );

  if (error || !externalId) {
    const mapped = mapSupporterRpcError(error ?? {}, {
      conflictCode: "external_id_conflict",
      conflictMessage:
        "This external ID is already assigned in this organization",
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { external_id: externalId },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function DELETE(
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

  let body: unknown = undefined;
  const rawText = await request.text();
  if (rawText.trim() !== "") {
    try {
      body = JSON.parse(rawText);
    } catch {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
  } else {
    const systemParam = request.nextUrl.searchParams.get("system");
    body = systemParam !== null ? { system: systemParam } : {};
  }

  const parsed = deleteExternalIdSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid system parameter",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  if (FINANCIAL_EXTERNAL_ID_SYSTEMS.has(parsed.data.system)) {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const admin = createSupabaseAdminClient();
  const { data: deletedId, error } = await admin.rpc(
    "delete_person_external_id",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_person_id: personId,
      p_system: parsed.data.system,
    },
  );

  if (error || !deletedId) {
    const mapped = mapSupporterRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { deleted_id: deletedId },
      { status: 200, headers: NO_STORE },
    ),
  );
}
