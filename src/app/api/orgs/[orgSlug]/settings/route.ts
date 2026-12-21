import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateOrgSettingsSchema } from "@/lib/validation/org";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

export async function PATCH(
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
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = updateOrgSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid settings input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: updatedOrg, error: orgError } = await admin
    .from("orgs")
    .update({
      name: parsed.data.name,
      brand_color: parsed.data.brand_color,
      timezone: parsed.data.timezone,
      logo_url: parsed.data.logo_url,
      external_donate_url: parsed.data.external_donate_url,
    })
    .eq("id", guard.org.id)
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at",
    )
    .single();

  if (orgError || !updatedOrg) {
    return guard.applyCookies(
      NextResponse.json(
        { error: orgError?.message ?? "Failed to update organization settings" },
        { status: 400 },
      ),
    );
  }

  const { error: settingsError } = await admin
    .from("org_private_settings")
    .upsert({
      org_id: guard.org.id,
      contact_email: parsed.data.contact_email,
    });

  if (settingsError) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to update contact email" },
        { status: 500 },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "org.settings_updated",
    targetType: "org",
    targetId: guard.org.id,
    metadata: {
      slug: guard.org.slug,
      updated_fields: [
        "name",
        "brand_color",
        "timezone",
        "logo_url",
        "external_donate_url",
        "contact_email",
      ],
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      { org: { ...updatedOrg, contact_email: parsed.data.contact_email } },
      { status: 200 },
    ),
  );
}
