import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { loadMergedOrgEmailTemplates } from "@/lib/email/email-settings-data";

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
    const templates = await loadMergedOrgEmailTemplates(guard.org.id);
    return guard.applyCookies(
      NextResponse.json({ templates }, { status: 200, headers: NO_STORE }),
    );
  } catch (err) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to load email templates",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
}
