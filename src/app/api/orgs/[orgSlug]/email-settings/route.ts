import { NextResponse, type NextRequest } from "next/server";
import {
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { loadOrgEmailSettings } from "@/lib/email/email-settings-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { updateEmailSettingsSchema } from "@/lib/validation/email-templates";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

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
    return guard.response;
  }

  try {
    const settings = await loadOrgEmailSettings(guard.org);
    if (!settings) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Organization email settings not found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(settings, { status: 200, headers: NO_STORE }),
    );
  } catch (err) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to load email settings",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
}

export async function PUT(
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
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = updateEmailSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid email settings input",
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
  const { error: rpcError } = await admin.rpc("update_org_email_settings", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_post_shift_followups_enabled: parsed.data.postShiftFollowupsEnabled,
    p_weekly_digest_enabled: parsed.data.weeklyDigestEnabled,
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

  const updated = await loadOrgEmailSettings(guard.org);
  if (!updated) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Organization email settings not found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(updated, { status: 200, headers: NO_STORE }),
  );
}
