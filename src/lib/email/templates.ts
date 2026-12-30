import { buildDigestUnsubscribeToken, deriveRawToken } from "@/lib/tokens";
import type { ShiftIcsPayloadEntry } from "@/lib/email/ics";
import {
  ALLOWED_TEMPLATE_TOKENS,
  escapeHtml,
  interpolateSubject,
  mapOutboxKindToTemplateKey,
  mapReminderKindToTemplateKey,
  renderCustomEmailParagraphs,
  resolveBrandColor,
  type CustomEmailTemplate,
} from "@/lib/email/template-renderer";
import { getContrastInk } from "@/lib/ui/format";

export type OutboxKind =
  | "confirm"
  | "confirm_resend"
  | "rsvp_changed"
  | "rsvp_cancelled"
  | "shift_changed"
  | "shift_cancelled"
  | "event_cancelled"
  | "waitlist_joined"
  | "waitlist_promoted"
  | "join_welcome";

export type ReminderKind = "24h" | "2h";

function normalizeBaseUrl(appBaseUrl: string): string {
  return appBaseUrl.replace(/\/+$/, "");
}

export function buildManageUrl(
  appBaseUrl: string,
  manageTokenId: string,
  keyVersion: number,
  secrets: Readonly<Record<string, string>>,
): string {
  const rawToken = deriveRawToken({
    purpose: "manage",
    keyVersion,
    rowId: manageTokenId,
    secrets,
  });
  return `${normalizeBaseUrl(appBaseUrl)}/m/${rawToken}`;
}

export function buildUnsubscribeUrl(
  appBaseUrl: string,
  personId: string,
  keyVersion: number,
  secrets: Readonly<Record<string, string>>,
): string {
  const rawToken = deriveRawToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets,
  });
  return `${normalizeBaseUrl(appBaseUrl)}/unsubscribe/${rawToken}`;
}

export function buildDigestUnsubscribeUrl(
  appBaseUrl: string,
  orgId: string,
  keyVersion: number,
  secrets: Readonly<Record<string, string>>,
): string {
  const token = buildDigestUnsubscribeToken({
    orgId,
    keyVersion,
    secrets,
  });
  return `${normalizeBaseUrl(appBaseUrl)}/unsubscribe/digest/${token}`;
}

export function formatShiftWindow(
  startsAt: string,
  endsAt: string,
  timeZone: string,
): string {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  try {
    const dateFmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const endFmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    return `${dateFmt.format(start)} – ${endFmt.format(end)}`;
  } catch {
    return `${start.toISOString()} – ${end.toISOString()}`;
  }
}

export interface RenderedEmailContent {
  subject: string;
  html: string;
  text: string;
}

export interface OutboxEmailTemplateInput {
  kind: OutboxKind;
  orgName: string;
  eventTitle: string;
  timeZone: string;
  recipientFirstName: string;
  addressText?: string | null;
  joinUrl?: string | null;
  shifts: ReadonlyArray<ShiftIcsPayloadEntry>;
  cancelledShifts?: ReadonlyArray<ShiftIcsPayloadEntry>;
  manageUrl?: string | null;
  brandColor?: string | null;
  customTemplate?: CustomEmailTemplate | null;
}

const OUTBOX_HEADINGS: Record<OutboxKind, { subjectPrefix: string; heading: string; intro: string }> = {
  confirm: {
    subjectPrefix: "Confirmed",
    heading: "You're signed up!",
    intro: "Thanks for volunteering. Your shift details and calendar invites are below.",
  },
  confirm_resend: {
    subjectPrefix: "Your RSVP details",
    heading: "Your RSVP details",
    intro: "Here is a copy of your current RSVP details and manage link.",
  },
  rsvp_changed: {
    subjectPrefix: "RSVP updated",
    heading: "Your shifts were updated",
    intro: "Your RSVP has been updated. Updated calendar invites are attached.",
  },
  rsvp_cancelled: {
    subjectPrefix: "RSVP cancelled",
    heading: "Your shift RSVP was cancelled",
    intro: "Your RSVP for the shift below has been cancelled.",
  },
  shift_changed: {
    subjectPrefix: "Shift time updated",
    heading: "A shift time has changed",
    intro: "An organizer updated the time for your upcoming shift. An updated calendar invite is attached.",
  },
  shift_cancelled: {
    subjectPrefix: "Shift cancelled",
    heading: "Your shift was cancelled",
    intro: "An organizer cancelled the shift below. A cancellation calendar file is attached.",
  },
  event_cancelled: {
    subjectPrefix: "Event cancelled",
    heading: "This event has been cancelled",
    intro: "An organizer cancelled this event and your upcoming shifts below.",
  },
  waitlist_joined: {
    subjectPrefix: "Waitlist confirmed",
    heading: "You're on the waitlist",
    intro:
      "Thanks for volunteering! You're on the waitlist for this shift, and we'll email you right away if a spot opens up. No action is needed right now.",
  },
  waitlist_promoted: {
    subjectPrefix: "Spot opened — confirmed",
    heading: "A spot opened up — you're in!",
    intro:
      "Good news: a spot opened up from the waitlist and your volunteer shift is now confirmed. Your calendar invite is attached below.",
  },
  join_welcome: {
    subjectPrefix: "Welcome",
    heading: "Thanks for joining!",
    intro:
      "We're glad you're here. Browse upcoming volunteer shifts and ways to plug in anytime.",
  },
};

export interface JoinWelcomeEmailTemplateInput {
  orgName: string;
  orgSlug: string;
  appBaseUrl: string;
  recipientFirstName: string;
  brandColor?: string | null;
}

export function buildJoinWelcomeEmailContent(
  input: JoinWelcomeEmailTemplateInput,
): RenderedEmailContent {
  const hubUrl = `${normalizeBaseUrl(input.appBaseUrl)}/${encodeURIComponent(input.orgSlug)}`;
  const buttonBg = resolveBrandColor(input.brandColor);
  const buttonFg = getContrastInk(buttonBg);
  const subject = `Welcome to ${input.orgName}!`;
  const text = [
    `Hi ${input.recipientFirstName},`,
    "",
    `Thanks for signing up to volunteer with ${input.orgName}! We're glad you're here.`,
    "",
    `Browse upcoming volunteer shifts: ${hubUrl}`,
    "",
    "Powered by Taro",
  ].join("\n");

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
        <h1 style="font-size: 22px; color: #1B1426; margin: 0 0 12px;">Thanks for joining!</h1>
        <p>Hi ${escapeHtml(input.recipientFirstName)},</p>
        <p>Thanks for signing up to volunteer with ${escapeHtml(input.orgName)}! We're glad you're here.</p>
        <p style="margin-top: 20px;"><a href="${escapeHtml(hubUrl)}" style="display: inline-block; padding: 11px 20px; background: ${buttonBg}; color: ${buttonFg}; text-decoration: none; border-radius: 8px; font-weight: 600;">See upcoming shifts</a></p>
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 14px;" />
        <p style="font-size: 11px; color: #544A66; margin: 0;">Powered by Taro</p>
      </div>
    </div>
  </body>
</html>`;

  return { subject, html, text };
}

export function buildOutboxEmailContent(
  input: OutboxEmailTemplateInput,
): RenderedEmailContent {
  const copy = OUTBOX_HEADINGS[input.kind];
  const isCancellation =
    input.kind === "rsvp_cancelled" ||
    input.kind === "shift_cancelled" ||
    input.kind === "event_cancelled";

  const subject = `${copy.subjectPrefix}: ${input.eventTitle} (${input.orgName})`;
  const formattedShifts = input.shifts.map((s) =>
    formatShiftWindow(s.starts_at, s.ends_at, input.timeZone),
  );
  const formattedCancelled = (input.cancelledShifts ?? []).map((s) =>
    formatShiftWindow(s.starts_at, s.ends_at, input.timeZone),
  );

  // Customized override path (only applies to editable engagement key: confirm).
  const editableKey = mapOutboxKindToTemplateKey(input.kind);
  if (editableKey && input.customTemplate) {
    const locationValue = input.addressText ?? (input.joinUrl ? "Online" : "");
    const variables: Record<string, string> = {
      first_name: input.recipientFirstName,
      org_name: input.orgName,
      event_title: input.eventTitle,
      location: locationValue,
    };
    const allowed = ALLOWED_TEMPLATE_TOKENS[editableKey];
    const customSubject = interpolateSubject(
      input.customTemplate.subject_template,
      variables,
      allowed,
    );
    const { text: customBodyText, htmlParagraphs } = renderCustomEmailParagraphs(
      input.customTemplate.body_template,
      variables,
      allowed,
    );
    const buttonBg = resolveBrandColor(input.brandColor);
    const buttonFg = getContrastInk(buttonBg);

    const customTextLines: string[] = [
      customBodyText,
      "",
      `Event: ${input.eventTitle}`,
      `Organization: ${input.orgName}`,
    ];
    if (formattedShifts.length > 0) {
      customTextLines.push("Shift(s):");
      for (const line of formattedShifts) {
        customTextLines.push(`  - ${line}`);
      }
    }
    if (input.addressText) {
      customTextLines.push(`Location: ${input.addressText}`);
    }
    if (input.joinUrl) {
      customTextLines.push(`Join link: ${input.joinUrl}`);
    }
    if (input.manageUrl) {
      customTextLines.push("", `Manage your RSVP: ${input.manageUrl}`);
    }
    customTextLines.push("", "Powered by Taro");

    const shiftsHtml = formattedShifts
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join("");

    const customHtml = `<!DOCTYPE html>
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
        <div style="margin: 18px 0; padding: 14px 16px; background-color: #EFEAF6; border: 1px solid #D8CCE8; border-radius: 10px;">
          <p style="margin: 0;"><strong>${escapeHtml(input.eventTitle)}</strong></p>
          ${
            formattedShifts.length > 0
              ? `<p style="margin: 8px 0 4px;"><strong>Shift(s):</strong></p><ul style="margin: 4px 0 0; padding-left: 18px;">${shiftsHtml}</ul>`
              : ""
          }
          ${
            input.addressText
              ? `<p style="margin: 8px 0 0;"><strong>Location:</strong> ${escapeHtml(input.addressText)}</p>`
              : ""
          }
          ${
            input.joinUrl
              ? `<p style="margin: 8px 0 0;"><strong>Join link:</strong> <a href="${escapeHtml(input.joinUrl)}" style="color: #5B3E8C;">${escapeHtml(input.joinUrl)}</a></p>`
              : ""
          }
        </div>
        ${
          input.manageUrl
            ? `<p style="margin-top: 20px;"><a href="${escapeHtml(input.manageUrl)}" style="display: inline-block; padding: 11px 20px; background: ${buttonBg}; color: ${buttonFg}; text-decoration: none; border-radius: 8px; font-weight: 600;">Manage RSVP</a></p>`
            : ""
        }
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 14px;" />
        <p style="font-size: 11px; color: #544A66; margin: 0;">Powered by Taro</p>
      </div>
    </div>
  </body>
</html>`;

    return {
      subject: customSubject,
      html: customHtml,
      text: customTextLines.join("\n"),
    };
  }

  // Exact V0.1 default path (#5B3E8C preserved for byte-identical snapshots).
  const textLines: string[] = [
    `Hi ${input.recipientFirstName},`,
    "",
    copy.intro,
    "",
    `Event: ${input.eventTitle}`,
    `Organization: ${input.orgName}`,
  ];

  if (formattedShifts.length > 0) {
    textLines.push(isCancellation ? "Cancelled shift(s):" : "Shift(s):");
    for (const line of formattedShifts) {
      textLines.push(`  - ${line}`);
    }
  }
  if (formattedCancelled.length > 0) {
    textLines.push("Removed shift(s):");
    for (const line of formattedCancelled) {
      textLines.push(`  - ${line}`);
    }
  }

  if (!isCancellation && input.addressText) {
    textLines.push(`Location: ${input.addressText}`);
  }
  if (!isCancellation && input.joinUrl) {
    textLines.push(`Join link: ${input.joinUrl}`);
  }
  if (input.manageUrl) {
    textLines.push("", `Manage your RSVP: ${input.manageUrl}`);
  }
  textLines.push("", "Powered by Taro");

  const shiftsHtml = formattedShifts
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");
  const cancelledHtml = formattedCancelled
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin: 0; padding: 24px 16px; background-color: #F7F5FA; color: #1B1426; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border: 1px solid #D8CCE8; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background-color: #5B3E8C;"></div>
      <div style="padding: 28px;">
        <p style="font-size: 13px; font-weight: 600; color: #544A66; margin: 0 0 8px;">${escapeHtml(input.orgName)}</p>
        <h1 style="font-size: 22px; color: #1B1426; margin: 0 0 12px;">${escapeHtml(copy.heading)}</h1>
        <p>Hi ${escapeHtml(input.recipientFirstName)},</p>
        <p>${escapeHtml(copy.intro)}</p>
        <div style="margin: 18px 0; padding: 14px 16px; background-color: #EFEAF6; border: 1px solid #D8CCE8; border-radius: 10px;">
          <p style="margin: 0;"><strong>${escapeHtml(input.eventTitle)}</strong></p>
          ${
            formattedShifts.length > 0
              ? `<p style="margin: 8px 0 4px;"><strong>${isCancellation ? "Cancelled shift(s):" : "Shift(s):"}</strong></p><ul style="margin: 4px 0 0; padding-left: 18px;">${shiftsHtml}</ul>`
              : ""
          }
          ${
            formattedCancelled.length > 0
              ? `<p style="margin: 8px 0 4px;"><strong>Removed shift(s):</strong></p><ul style="margin: 4px 0 0; padding-left: 18px;">${cancelledHtml}</ul>`
              : ""
          }
          ${
            !isCancellation && input.addressText
              ? `<p style="margin: 8px 0 0;"><strong>Location:</strong> ${escapeHtml(input.addressText)}</p>`
              : ""
          }
          ${
            !isCancellation && input.joinUrl
              ? `<p style="margin: 8px 0 0;"><strong>Join link:</strong> <a href="${escapeHtml(input.joinUrl)}" style="color: #5B3E8C;">${escapeHtml(input.joinUrl)}</a></p>`
              : ""
          }
        </div>
        ${
          input.manageUrl
            ? `<p style="margin-top: 20px;"><a href="${escapeHtml(input.manageUrl)}" style="display: inline-block; padding: 11px 20px; background: #5B3E8C; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">Manage RSVP</a></p>`
            : ""
        }
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 14px;" />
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

export interface ReminderEmailTemplateInput {
  kind: ReminderKind;
  orgName: string;
  eventTitle: string;
  timeZone: string;
  recipientFirstName: string;
  startsAt: string;
  endsAt: string;
  addressText?: string | null;
  joinUrl?: string | null;
  manageUrl?: string | null;
  unsubscribeUrl: string;
  brandColor?: string | null;
  customTemplate?: CustomEmailTemplate | null;
}

export function buildReminderEmailContent(
  input: ReminderEmailTemplateInput,
): RenderedEmailContent {
  const windowLabel = input.kind === "24h" ? "tomorrow" : "in about 2 hours";
  const shiftLine = formatShiftWindow(
    input.startsAt,
    input.endsAt,
    input.timeZone,
  );

  // Customized override path (preserves shift window, location, join link, Manage RSVP, and unsubscribe footer).
  if (input.customTemplate) {
    const templateKey = mapReminderKindToTemplateKey(input.kind);
    const locationValue = input.addressText ?? (input.joinUrl ? "Online" : "");
    const variables: Record<string, string> = {
      first_name: input.recipientFirstName,
      org_name: input.orgName,
      event_title: input.eventTitle,
      shift_time: shiftLine,
      location: locationValue,
    };
    const allowed = ALLOWED_TEMPLATE_TOKENS[templateKey];
    const customSubject = interpolateSubject(
      input.customTemplate.subject_template,
      variables,
      allowed,
    );
    const { text: customBodyText, htmlParagraphs } = renderCustomEmailParagraphs(
      input.customTemplate.body_template,
      variables,
      allowed,
    );
    const buttonBg = resolveBrandColor(input.brandColor);
    const buttonFg = getContrastInk(buttonBg);

    const customTextLines: string[] = [
      customBodyText,
      "",
      `Event: ${input.eventTitle}`,
      `Organization: ${input.orgName}`,
      `Shift: ${shiftLine}`,
    ];
    if (input.addressText) {
      customTextLines.push(`Location: ${input.addressText}`);
    }
    if (input.joinUrl) {
      customTextLines.push(`Join link: ${input.joinUrl}`);
    }
    if (input.manageUrl) {
      customTextLines.push("", `Manage or cancel your RSVP: ${input.manageUrl}`);
    }
    customTextLines.push(
      "",
      `Unsubscribe from reminder and follow-up emails: ${input.unsubscribeUrl}`,
      "Powered by Taro",
    );

    const customHtml = `<!DOCTYPE html>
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
        <div style="margin: 18px 0; padding: 14px 16px; background-color: #EFEAF6; border: 1px solid #D8CCE8; border-radius: 10px;">
          <p style="margin: 0;"><strong>${escapeHtml(input.eventTitle)}</strong><br/>${escapeHtml(shiftLine)}</p>
          ${
            input.addressText
              ? `<p style="margin: 8px 0 0;"><strong>Location:</strong> ${escapeHtml(input.addressText)}</p>`
              : ""
          }
          ${
            input.joinUrl
              ? `<p style="margin: 8px 0 0;"><strong>Join link:</strong> <a href="${escapeHtml(input.joinUrl)}" style="color: #5B3E8C;">${escapeHtml(input.joinUrl)}</a></p>`
              : ""
          }
        </div>
        ${
          input.manageUrl
            ? `<p style="margin-top: 20px;"><a href="${escapeHtml(input.manageUrl)}" style="display: inline-block; padding: 11px 20px; background: ${buttonBg}; color: ${buttonFg}; text-decoration: none; border-radius: 8px; font-weight: 600;">Manage RSVP</a></p>`
            : ""
        }
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 16px;" />
        <p style="font-size: 12px; color: #544A66; margin: 0 0 6px;">
          You're receiving this reminder for an upcoming shift you signed up for.
          <a href="${escapeHtml(input.unsubscribeUrl)}" style="color: #5B3E8C;">Unsubscribe from reminder and follow-up emails</a>.
        </p>
        <p style="font-size: 11px; color: #544A66; margin: 0;">Powered by Taro</p>
      </div>
    </div>
  </body>
</html>`;

    return {
      subject: customSubject,
      html: customHtml,
      text: customTextLines.join("\n"),
    };
  }

  // Exact V0.1 default path (#5B3E8C preserved for byte-identical snapshots).
  const subject = `Reminder (${input.kind}): ${input.eventTitle} (${input.orgName})`;

  const textLines: string[] = [
    `Hi ${input.recipientFirstName},`,
    "",
    `Friendly reminder that your volunteer shift is coming up ${windowLabel}:`,
    "",
    `Event: ${input.eventTitle}`,
    `Organization: ${input.orgName}`,
    `Shift: ${shiftLine}`,
  ];
  if (input.addressText) {
    textLines.push(`Location: ${input.addressText}`);
  }
  if (input.joinUrl) {
    textLines.push(`Join link: ${input.joinUrl}`);
  }
  if (input.manageUrl) {
    textLines.push("", `Manage or cancel your RSVP: ${input.manageUrl}`);
  }
  textLines.push(
    "",
    `Unsubscribe from reminder emails: ${input.unsubscribeUrl}`,
    "Powered by Taro",
  );

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin: 0; padding: 24px 16px; background-color: #F7F5FA; color: #1B1426; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border: 1px solid #D8CCE8; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background-color: #5B3E8C;"></div>
      <div style="padding: 28px;">
        <p style="font-size: 13px; font-weight: 600; color: #544A66; margin: 0 0 8px;">${escapeHtml(input.orgName)}</p>
        <h1 style="font-size: 22px; color: #1B1426; margin: 0 0 12px;">Reminder: your shift is ${escapeHtml(windowLabel)}</h1>
        <p>Hi ${escapeHtml(input.recipientFirstName)},</p>
        <div style="margin: 18px 0; padding: 14px 16px; background-color: #EFEAF6; border: 1px solid #D8CCE8; border-radius: 10px;">
          <p style="margin: 0;"><strong>${escapeHtml(input.eventTitle)}</strong><br/>${escapeHtml(shiftLine)}</p>
          ${
            input.addressText
              ? `<p style="margin: 8px 0 0;"><strong>Location:</strong> ${escapeHtml(input.addressText)}</p>`
              : ""
          }
          ${
            input.joinUrl
              ? `<p style="margin: 8px 0 0;"><strong>Join link:</strong> <a href="${escapeHtml(input.joinUrl)}" style="color: #5B3E8C;">${escapeHtml(input.joinUrl)}</a></p>`
              : ""
          }
        </div>
        ${
          input.manageUrl
            ? `<p style="margin-top: 20px;"><a href="${escapeHtml(input.manageUrl)}" style="display: inline-block; padding: 11px 20px; background: #5B3E8C; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">Manage RSVP</a></p>`
            : ""
        }
        <hr style="border: 0; border-top: 1px solid #D8CCE8; margin: 28px 0 16px;" />
        <p style="font-size: 12px; color: #544A66; margin: 0 0 6px;">
          You're receiving this reminder for an upcoming shift you signed up for.
          <a href="${escapeHtml(input.unsubscribeUrl)}" style="color: #5B3E8C;">Unsubscribe from reminder emails</a>.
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
