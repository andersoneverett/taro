import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { loadMergedOrgEmailTemplates } from "@/lib/email/email-settings-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  parseUpsertEmailTemplate,
  templateKeySchema,
} from "@/lib/validation/email-templates";

interface RouteContext {
  params: Promise<{ orgSlug: string; templateKey: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function PUT(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, templateKey } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const parsedKey = templateKeySchema.safeParse(templateKey);
  if (!parsedKey.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: `Invalid template key: ${templateKey}` },
        { status: 422, headers: NO_STORE },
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

  const parsed = parseUpsertEmailTemplate(parsedKey.data, body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid email template input",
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
  const { error: rpcError } = await admin.rpc("upsert_org_email_template", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_template_key: parsedKey.data,
    p_subject_template: parsed.data.subjectTemplate,
    p_body_template: parsed.data.bodyTemplate,
  });

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : 422;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message },
        { status, headers: NO_STORE },
      ),
    );
  }

  const templates = await loadMergedOrgEmailTemplates(guard.org.id);
  const template = templates.find((t) => t.key === parsedKey.data)!;
  return guard.applyCookies(
    NextResponse.json({ template }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, templateKey } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const parsedKey = templateKeySchema.safeParse(templateKey);
  if (!parsedKey.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: `Invalid template key: ${templateKey}` },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: rpcResult, error: rpcError } = await admin.rpc(
    "reset_org_email_template",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_template_key: parsedKey.data,
    },
  );

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : 422;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message },
        { status, headers: NO_STORE },
      ),
    );
  }

  const reset = Boolean(
    rpcResult &&
      typeof rpcResult === "object" &&
      (rpcResult as { reset?: boolean }).reset,
  );
  const templates = await loadMergedOrgEmailTemplates(guard.org.id);
  const template = templates.find((t) => t.key === parsedKey.data)!;
  return guard.applyCookies(
    NextResponse.json({ reset, template }, { status: 200, headers: NO_STORE }),
  );
}
