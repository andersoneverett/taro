import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  getFromAddress,
  MissingEmailFromAddressError,
  sendSingleEmail,
} from "@/lib/email/resend";
import { renderSampleEmailTemplate } from "@/lib/email/sample-preview";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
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

  const parsed = previewEmailTemplateSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid test email template input",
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
  const { data: privateSettings, error: settingsError } = await admin
    .from("org_private_settings")
    .select("contact_email")
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (settingsError) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not load workspace contact email." },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const contactEmail = privateSettings?.contact_email?.trim() ?? "";
  if (!contactEmail) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Save a workspace contact email in General Settings before sending a test email.",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const { data: suppressedRow } = await admin
    .from("email_suppressions")
    .select("email")
    .eq("email", contactEmail.toLowerCase())
    .maybeSingle();

  if (suppressedRow) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Your workspace contact email is blocked from receiving email due to a prior bounce or complaint. Update it in General Settings first.",
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  let fromAddress: string;
  try {
    fromAddress = getFromAddress();
  } catch (err) {
    const message =
      err instanceof MissingEmailFromAddressError
        ? "Email sending is not configured yet. Ask your platform operator to configure a verified sender address."
        : "Email sender configuration error.";
    return guard.applyCookies(
      NextResponse.json({ error: message }, { status: 503, headers: NO_STORE }),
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

  const testSubject = `[Test] ${rendered.subject}`.slice(0, 160);
  const sendResult = await sendSingleEmail({
    email: {
      from: fromAddress,
      to: contactEmail,
      subject: testSubject,
      html: rendered.html,
      text: rendered.text,
      reply_to: contactEmail,
    },
    idempotencyKey: `template-test-${guard.org.id}-${templateKey}-${Date.now()}`,
  });

  if (!sendResult.ok) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Could not deliver the test email right now. Please try again in a moment.",
        },
        { status: 502, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        ok: true,
        sentTo: contactEmail,
        subject: testSubject,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
