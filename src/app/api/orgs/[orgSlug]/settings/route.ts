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
  const { data: existingOrg } = await admin
    .from("orgs")
    .select("logo_url")
    .eq("id", guard.org.id)
    .maybeSingle();

  const { data: updatedOrg, error: orgError } = await admin
    .from("orgs")
    .update({
      name: parsed.data.name,
      brand_color: parsed.data.brand_color,
      timezone: parsed.data.timezone,
      ...(parsed.data.logo_url !== undefined
        ? { logo_url: parsed.data.logo_url }
        : { logo_url: existingOrg?.logo_url ?? null }),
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

  const privateSettingsUpsert: {
    org_id: string;
    contact_email: string;
    paid_for_by?: string | null;
    mailing_address?: string | null;
  } = {
    org_id: guard.org.id,
    contact_email: parsed.data.contact_email,
  };
  const updatedFields = [
    "name",
    "brand_color",
    "timezone",
    ...(parsed.data.logo_url !== undefined ? ["logo_url"] : []),
    "external_donate_url",
    "contact_email",
  ];
  if (parsed.data.paid_for_by !== undefined) {
    privateSettingsUpsert.paid_for_by = parsed.data.paid_for_by;
    updatedFields.push("paid_for_by");
  }
  if (parsed.data.mailing_address !== undefined) {
    privateSettingsUpsert.mailing_address = parsed.data.mailing_address;
    updatedFields.push("mailing_address");
  }

  const { data: savedSettings, error: settingsError } = await admin
    .from("org_private_settings")
    .upsert(privateSettingsUpsert)
    .select("contact_email, paid_for_by, mailing_address")
    .single();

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
      updated_fields: updatedFields,
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        org: {
          ...updatedOrg,
          contact_email: savedSettings?.contact_email ?? parsed.data.contact_email,
          paid_for_by: savedSettings?.paid_for_by ?? null,
          mailing_address: savedSettings?.mailing_address ?? null,
        },
      },
      { status: 200 },
    ),
  );
}
