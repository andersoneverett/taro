/**
 * Pure email template token engine, strict validator, and safe plain-text renderer.
 * Zero database or React imports.
 * Governing spec: docs/batch-d-email-templates-and-followups-spec.md (v1.2) Section 5.
 */
import { getContrastInk } from "@/lib/ui/format";

export const EDITABLE_TEMPLATE_KEYS = [
  "confirm",
  "reminder_24h",
  "reminder_2h",
  "post_shift_thanks",
  "missed_shift_reengage",
] as const;

export type EditableTemplateKey = (typeof EDITABLE_TEMPLATE_KEYS)[number];

export const ALLOWED_TEMPLATE_TOKENS: Record<
  EditableTemplateKey,
  readonly string[]
> = {
  confirm: ["first_name", "org_name", "event_title", "location"],
  reminder_24h: [
    "first_name",
    "org_name",
    "event_title",
    "shift_time",
    "location",
  ],
  reminder_2h: [
    "first_name",
    "org_name",
    "event_title",
    "shift_time",
    "location",
  ],
  post_shift_thanks: [
    "first_name",
    "org_name",
    "event_title",
    "shift_time",
    "events_url",
  ],
  missed_shift_reengage: [
    "first_name",
    "org_name",
    "event_title",
    "shift_time",
    "events_url",
  ],
};

export interface TemplateMetadataEntry {
  key: EditableTemplateKey;
  label: string;
  category: string;
  defaultSubject: string;
  defaultBody: string;
  systemBlocks: readonly string[];
}

export const TEMPLATE_METADATA: Record<
  EditableTemplateKey,
  TemplateMetadataEntry
> = {
  confirm: {
    key: "confirm",
    label: "RSVP Confirmation",
    category: "Transactional",
    defaultSubject: "Confirmed: {{event_title}} ({{org_name}})",
    defaultBody:
      "Hi {{first_name}},\n\nThanks for volunteering. Your shift details and calendar invites are below.",
    systemBlocks: [
      "Shift date/time list",
      "Location or private join link",
      ".ics calendar invite attachments",
      "Manage RSVP button",
    ],
  },
  reminder_24h: {
    key: "reminder_24h",
    label: "24-Hour Shift Reminder",
    category: "Automated Reminder",
    defaultSubject: "Reminder (24h): {{event_title}} ({{org_name}})",
    defaultBody:
      "Hi {{first_name}},\n\nFriendly reminder that your volunteer shift is coming up tomorrow.",
    systemBlocks: [
      "Shift window",
      "Location or private join link",
      "Manage RSVP button",
      "RFC 8058 unsubscribe headers & footer",
    ],
  },
  reminder_2h: {
    key: "reminder_2h",
    label: "2-Hour Shift Reminder",
    category: "Automated Reminder",
    defaultSubject: "Reminder (2h): {{event_title}} ({{org_name}})",
    defaultBody:
      "Hi {{first_name}},\n\nFriendly reminder that your volunteer shift is coming up in about 2 hours.",
    systemBlocks: [
      "Shift window",
      "Location or private join link",
      "Manage RSVP button",
      "RFC 8058 unsubscribe headers & footer",
    ],
  },
  post_shift_thanks: {
    key: "post_shift_thanks",
    label: "Post-Shift Thank You",
    category: "Post-Shift Follow-Up",
    defaultSubject: "Thank you for volunteering at {{event_title}}!",
    defaultBody:
      "Hi {{first_name}},\n\nThank you for showing up for {{event_title}} with {{org_name}} ({{shift_time}}). Your time makes a real difference.\n\nReady to join us again? Browse upcoming shifts below.",
    systemBlocks: [
      '"See upcoming shifts" button',
      "RFC 8058 unsubscribe headers & footer",
    ],
  },
  missed_shift_reengage: {
    key: "missed_shift_reengage",
    label: "Missed Shift Re-Engagement",
    category: "Post-Shift Follow-Up",
    defaultSubject: "We missed you at {{event_title}}",
    defaultBody:
      "Hi {{first_name}},\n\nWe missed you at {{event_title}} ({{shift_time}}) with {{org_name}}—we know schedules change!\n\nWe would love to see you at an upcoming shift whenever it works for you.",
    systemBlocks: [
      '"Sign up for another shift" button',
      "RFC 8058 unsubscribe headers & footer",
    ],
  },
};

export const DEFAULT_EMAIL_TEMPLATES: Record<
  EditableTemplateKey,
  { subjectTemplate: string; bodyTemplate: string }
> = {
  confirm: {
    subjectTemplate: TEMPLATE_METADATA.confirm.defaultSubject,
    bodyTemplate: TEMPLATE_METADATA.confirm.defaultBody,
  },
  reminder_24h: {
    subjectTemplate: TEMPLATE_METADATA.reminder_24h.defaultSubject,
    bodyTemplate: TEMPLATE_METADATA.reminder_24h.defaultBody,
  },
  reminder_2h: {
    subjectTemplate: TEMPLATE_METADATA.reminder_2h.defaultSubject,
    bodyTemplate: TEMPLATE_METADATA.reminder_2h.defaultBody,
  },
  post_shift_thanks: {
    subjectTemplate: TEMPLATE_METADATA.post_shift_thanks.defaultSubject,
    bodyTemplate: TEMPLATE_METADATA.post_shift_thanks.defaultBody,
  },
  missed_shift_reengage: {
    subjectTemplate: TEMPLATE_METADATA.missed_shift_reengage.defaultSubject,
    bodyTemplate: TEMPLATE_METADATA.missed_shift_reengage.defaultBody,
  },
};

export interface CustomEmailTemplate {
  subject_template: string;
  body_template: string;
}

const TOKEN_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
export const DEFAULT_EMAIL_BRAND_COLOR = "#5B3E8C";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function resolveBrandColor(brandColor?: string | null): string {
  if (typeof brandColor === "string" && HEX_COLOR_REGEX.test(brandColor.trim())) {
    return brandColor.trim();
  }
  return DEFAULT_EMAIL_BRAND_COLOR;
}

export function validateTemplateTokens(
  templateKey: EditableTemplateKey,
  text: string,
):
  | { ok: true }
  | { ok: false; invalidTokens: string[]; hasUnclosedDelimiters: boolean } {
  const allowed = new Set(ALLOWED_TEMPLATE_TOKENS[templateKey]);
  const invalidTokens: string[] = [];

  const stripped = text.replace(TOKEN_REGEX, (_match, tokenName: string) => {
    if (!allowed.has(tokenName) && !invalidTokens.includes(tokenName)) {
      invalidTokens.push(tokenName);
    }
    return "";
  });

  const hasUnclosedDelimiters =
    stripped.includes("{{") || stripped.includes("}}");

  if (invalidTokens.length > 0 || hasUnclosedDelimiters) {
    return {
      ok: false,
      invalidTokens,
      hasUnclosedDelimiters,
    };
  }

  return { ok: true };
}

export function interpolateSubject(
  template: string,
  variables: Readonly<Record<string, string>>,
  allowedTokens: ReadonlyArray<string>,
): string {
  const allowed = new Set(allowedTokens);
  const replaced = template.replace(TOKEN_REGEX, (_match, tokenName: string) => {
    if (!allowed.has(tokenName)) {
      return "";
    }
    return variables[tokenName] ?? "";
  });
  return replaced.replace(/[\r\n]+/g, " ").trim().slice(0, 160);
}

export function renderCustomEmailParagraphs(
  template: string,
  variables: Readonly<Record<string, string>>,
  allowedTokens: ReadonlyArray<string>,
): { text: string; htmlParagraphs: string } {
  const allowed = new Set(allowedTokens);
  const interpolated = template
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(TOKEN_REGEX, (_match, tokenName: string) => {
      if (!allowed.has(tokenName)) {
        return "";
      }
      return variables[tokenName] ?? "";
    })
    .trim();

  const paragraphs = interpolated
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const htmlParagraphs = paragraphs
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("\n    ");

  return {
    text: paragraphs.join("\n\n"),
    htmlParagraphs,
  };
}

export function mapOutboxKindToTemplateKey(
  kind: string,
): EditableTemplateKey | null {
  return kind === "confirm" ? "confirm" : null;
}

export function mapReminderKindToTemplateKey(
  kind: "24h" | "2h",
): EditableTemplateKey {
  return kind === "24h" ? "reminder_24h" : "reminder_2h";
}

export interface FollowupEmailTemplateInput {
  kind: "post_shift_thanks" | "missed_shift_reengage";
  orgName: string;
  brandColor?: string | null;
  eventTitle: string;
  shiftTime: string;
  recipientFirstName: string;
  eventsUrl: string;
  unsubscribeUrl: string;
  customTemplate?: CustomEmailTemplate | null;
}

export function renderFollowupEmailContent(
  input: FollowupEmailTemplateInput,
): { subject: string; html: string; text: string } {
  const defaults = DEFAULT_EMAIL_TEMPLATES[input.kind];
  const subjectTemplate =
    input.customTemplate?.subject_template ?? defaults.subjectTemplate;
  const bodyTemplate =
    input.customTemplate?.body_template ?? defaults.bodyTemplate;

  const variables: Record<string, string> = {
    first_name: input.recipientFirstName,
    org_name: input.orgName,
    event_title: input.eventTitle,
    shift_time: input.shiftTime,
    events_url: input.eventsUrl,
  };
  const allowed = ALLOWED_TEMPLATE_TOKENS[input.kind];

  const subject = interpolateSubject(subjectTemplate, variables, allowed);
  const { text: bodyText, htmlParagraphs } = renderCustomEmailParagraphs(
    bodyTemplate,
    variables,
    allowed,
  );

  const ctaLabel =
    input.kind === "post_shift_thanks"
      ? "See upcoming shifts"
      : "Sign up for another shift";
  const buttonBg = resolveBrandColor(input.brandColor);
  const buttonFg = getContrastInk(buttonBg);

  const textLines: string[] = [
    bodyText,
    "",
    `${ctaLabel}: ${input.eventsUrl}`,
    "",
    `Unsubscribe from reminder and follow-up emails: ${input.unsubscribeUrl}`,
    "Powered by Taro",
  ];

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
  </head>
  <body style="margin: 0; padding: 24px 16px; background-color: #F7F5FA; color: #1B1426; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border: 1px solid #D8CCE8; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background-color: ${buttonBg};"></div>
      <div style="padding: 28px;">
        <p style="font-size: 13px; font-weight: 600; color: #544A66; margin: 0 0 8px;">${escapeHtml(input.orgName)}</p>
        ${htmlParagraphs}
        <p style="margin-top: 20px;"><a href="${escapeHtml(input.eventsUrl)}" style="display: inline-block; padding: 11px 20px; background: ${buttonBg}; color: ${buttonFg}; text-decoration: none; border-radius: 8px; font-weight: 600;">${escapeHtml(ctaLabel)}</a></p>
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 16px;" />
        <p style="font-size: 12px; color: #544A66; margin: 0 0 6px;">
          You're receiving this follow-up for a shift with ${escapeHtml(input.orgName)}.
          <a href="${escapeHtml(input.unsubscribeUrl)}" style="color: #5B3E8C;">Unsubscribe from reminder and follow-up emails</a>.
        </p>
        <p style="font-size: 11px; color: #544A66; margin: 0;">Powered by Taro</p>
      </div>
    </div>
  </body>
</html>`;

  return {
    subject,
    html,
    text: textLines.join("\n"),
  };
}
