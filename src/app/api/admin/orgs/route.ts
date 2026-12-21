import { NextResponse, type NextRequest } from "next/server";
import { requirePlatformAdmin, writeAuditLog } from "@/lib/auth/guards";
import {
  InviteConflictError,
  inviteOrAddOrgMember,
} from "@/lib/auth/invite";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { createOrgSchema } from "@/lib/validation/org";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: orgs, error } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at, is_demo, created_at, org_private_settings(contact_email)",
    )
    .order("created_at", { ascending: false });

  if (error) {
    return guard.applyCookies(
      NextResponse.json({ error: "Failed to load organizations" }, { status: 500 }),
    );
  }

  const enriched = await Promise.all(
    (orgs ?? []).map(async (org) => {
      const { data: admins } = await admin.rpc("list_org_admin_accessibility", {
        p_org_id: org.id,
      });
      const settings = Array.isArray(org.org_private_settings)
        ? org.org_private_settings[0]
        : org.org_private_settings;
      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        brand_color: org.brand_color,
        timezone: org.timezone,
        logo_url: org.logo_url,
        external_donate_url: org.external_donate_url,
        status: org.status,
        suspended_at: org.suspended_at,
        is_demo: org.is_demo,
        created_at: org.created_at,
        contact_email: settings?.contact_email ?? "",
        admins: admins ?? [],
      };
    }),
  );

  return guard.applyCookies(
    NextResponse.json(
      { orgs: enriched },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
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

  const parsed = createOrgSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid organization details",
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
  const { data: org, error: orgError } = await admin
    .from("orgs")
    .insert({
      name: parsed.data.name,
      slug: parsed.data.slug,
      brand_color: parsed.data.brand_color,
      timezone: parsed.data.timezone,
      logo_url: parsed.data.logo_url,
      external_donate_url: parsed.data.external_donate_url,
      status: "active",
    })
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at, is_demo, created_at",
    )
    .single();

  if (orgError || !org) {
    if (orgError?.code === "23505") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "An organization with this slug already exists", code: "slug_taken" },
          { status: 409 },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: orgError?.message ?? "Failed to create organization" },
        { status: 400 },
      ),
    );
  }

  const { error: settingsError } = await admin
    .from("org_private_settings")
    .insert({
      org_id: org.id,
      contact_email: parsed.data.contact_email,
    });

  if (settingsError) {
    await admin.from("orgs").delete().eq("id", org.id);
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to save organization contact settings" },
        { status: 500 },
      ),
    );
  }

  let inviteResult;
  try {
    inviteResult = await inviteOrAddOrgMember({
      orgId: org.id,
      email: parsed.data.first_admin_email,
      role: "admin",
      actorUserId: guard.auth.userId,
    });
  } catch (err: unknown) {
    // Roll back org creation if inviting the first admin fails.
    await admin.from("orgs").delete().eq("id", org.id);
    const status = err instanceof InviteConflictError ? 409 : 500;
    const message =
      err instanceof Error ? err.message : "Failed to invite first admin";
    return guard.applyCookies(
      NextResponse.json({ error: message }, { status }),
    );
  }

  await writeAuditLog({
    orgId: org.id,
    actorUserId: guard.auth.userId,
    action: "org.created",
    targetType: "org",
    targetId: org.id,
    metadata: {
      slug: org.slug,
      first_admin_existing_user: inviteResult.existingUser,
    },
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        org,
        firstAdmin: {
          userId: inviteResult.userId,
          membershipId: inviteResult.membershipId,
          existingUser: inviteResult.existingUser,
        },
      },
      { status: 201 },
    ),
  );
}
