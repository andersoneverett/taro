import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { renderSampleEmailTemplate } from "@/lib/email/sample-preview";
import { getServerEnv } from "@/lib/env";
import { previewEmailTemplateSchema } from "@/lib/validation/email-templates";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(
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

  const parsed = previewEmailTemplateSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid preview template input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const { templateKey, subjectTemplate, bodyTemplate } = parsed.data;
  const rendered = renderSampleEmailTemplate({
    templateKey,
    subjectTemplate,
    bodyTemplate,
    orgName: guard.org.name,
    orgSlug: guard.org.slug,
    orgTimezone: guard.org.timezone,
    brandColor: guard.org.brand_color,
    appBaseUrl: env.APP_BASE_URL,
  });

  return guard.applyCookies(
    NextResponse.json(rendered, { status: 200, headers: NO_STORE }),
  );
}
