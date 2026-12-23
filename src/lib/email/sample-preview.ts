import {
  renderFollowupEmailContent,
  type EditableTemplateKey,
} from "@/lib/email/template-renderer";
import {
  buildOutboxEmailContent,
  buildReminderEmailContent,
  formatShiftWindow,
} from "@/lib/email/templates";

export interface SampleEmailRenderInput {
  templateKey: EditableTemplateKey;
  subjectTemplate: string;
  bodyTemplate: string;
  orgName: string;
  orgSlug: string;
  orgTimezone: string;
  brandColor: string | null;
  appBaseUrl: string;
}

export interface RenderedSampleEmail {
  subject: string;
  html: string;
  text: string;
}

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

/**
 * Renders any editable email template with realistic sample volunteer/event data
 * for both in-app preview and test-send delivery.
 */
export function renderSampleEmailTemplate(
  input: SampleEmailRenderInput,
): RenderedSampleEmail {
  const baseUrl = normalizeBaseUrl(input.appBaseUrl);
  const customTemplate = {
    subject_template: input.subjectTemplate,
    body_template: input.bodyTemplate,
  };

  const sampleStart = new Date(Date.now() + 24 * 3600_000).toISOString();
  const sampleEnd = new Date(Date.now() + 26 * 3600_000).toISOString();
  const sampleEventTitle = "Weekend Neighborhood Canvass";
  const sampleAddress = "123 Main Street, Community Center";
  const sampleFirstName = "Jordan";
  const sampleManageUrl = `${baseUrl}/m/sample-preview-link`;
  const sampleUnsubscribeUrl = `${baseUrl}/unsubscribe/sample-preview-link`;
  const sampleEventsUrl = `${baseUrl}/${input.orgSlug}`;

  if (input.templateKey === "confirm") {
    return buildOutboxEmailContent({
      kind: "confirm",
      orgName: input.orgName,
      eventTitle: sampleEventTitle,
      timeZone: input.orgTimezone,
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
      brandColor: input.brandColor,
      customTemplate,
    });
  }

  if (
    input.templateKey === "reminder_24h" ||
    input.templateKey === "reminder_2h"
  ) {
    return buildReminderEmailContent({
      kind: input.templateKey === "reminder_24h" ? "24h" : "2h",
      orgName: input.orgName,
      eventTitle: sampleEventTitle,
      timeZone: input.orgTimezone,
      recipientFirstName: sampleFirstName,
      startsAt: sampleStart,
      endsAt: sampleEnd,
      addressText: sampleAddress,
      joinUrl: null,
      manageUrl: sampleManageUrl,
      unsubscribeUrl: sampleUnsubscribeUrl,
      brandColor: input.brandColor,
      customTemplate,
    });
  }

  return renderFollowupEmailContent({
    kind: input.templateKey,
    orgName: input.orgName,
    brandColor: input.brandColor,
    eventTitle: sampleEventTitle,
    shiftTime: formatShiftWindow(sampleStart, sampleEnd, input.orgTimezone),
    recipientFirstName: sampleFirstName,
    eventsUrl: sampleEventsUrl,
    unsubscribeUrl: sampleUnsubscribeUrl,
    customTemplate,
  });
}
