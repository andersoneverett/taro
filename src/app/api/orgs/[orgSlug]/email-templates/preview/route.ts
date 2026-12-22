import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { renderFollowupEmailContent } from "@/lib/email/template-renderer";
import {
  buildOutboxEmailContent,
  buildReminderEmailContent,
  formatShiftWindow,
} from "@/lib/email/templates";
import { previewEmailTemplateSchema } from "@/lib/validation/email-templates";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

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
  const baseUrl = normalizeBaseUrl(env.APP_BASE_URL);
  const { templateKey, subjectTemplate, bodyTemplate } = parsed.data;
  const customTemplate = {
    subject_template: subjectTemplate,
    body_template: bodyTemplate,
  };

  const sampleStart = new Date(Date.now() + 24 * 3600_000).toISOString();
  const sampleEnd = new Date(Date.now() + 26 * 3600_000).toISOString();
  const sampleEventTitle = "Weekend Neighborhood Canvass";
  const sampleAddress = "123 Main Street, Community Center";
  const sampleFirstName = "Jordan";
  const sampleManageUrl = `${baseUrl}/m/sample-preview-link`;
  const sampleUnsubscribeUrl = `${baseUrl}/unsubscribe/sample-preview-link`;
  const sampleEventsUrl = `${baseUrl}/${guard.org.slug}`;

  let rendered: { subject: string; html: string; text: string };
  if (templateKey === "confirm") {
    rendered = buildOutboxEmailContent({
      kind: "confirm",
      orgName: guard.org.name,
      eventTitle: sampleEventTitle,
      timeZone: guard.org.timezone,
      recipientFirstName: sampleFirstName,
      addressText: sampleAddress,
      joinUrl: null,
      shifts: [
        {
          shift_id: "00000000-0000-0000-0000-000000000000",
          sequence: 0,
          starts_at: sampleStart,
          ends_at: sampleEnd,
        },
      ],
      manageUrl: sampleManageUrl,
      brandColor: guard.org.brand_color,
      customTemplate,
    });
  } else if (templateKey === "reminder_24h" || templateKey === "reminder_2h") {
    rendered = buildReminderEmailContent({
      kind: templateKey === "reminder_24h" ? "24h" : "2h",
      orgName: guard.org.name,
      eventTitle: sampleEventTitle,
      timeZone: guard.org.timezone,
      recipientFirstName: sampleFirstName,
      startsAt: sampleStart,
      endsAt: sampleEnd,
      addressText: sampleAddress,
      joinUrl: null,
      manageUrl: sampleManageUrl,
      unsubscribeUrl: sampleUnsubscribeUrl,
      brandColor: guard.org.brand_color,
      customTemplate,
    });
  } else {
    rendered = renderFollowupEmailContent({
      kind: templateKey,
      orgName: guard.org.name,
      brandColor: guard.org.brand_color,
      eventTitle: sampleEventTitle,
      shiftTime: formatShiftWindow(sampleStart, sampleEnd, guard.org.timezone),
      recipientFirstName: sampleFirstName,
      eventsUrl: sampleEventsUrl,
      unsubscribeUrl: sampleUnsubscribeUrl,
      customTemplate,
    });
  }

  return guard.applyCookies(
    NextResponse.json(rendered, { status: 200, headers: NO_STORE }),
  );
}
