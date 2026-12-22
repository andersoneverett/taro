export type IcsMethod = "REQUEST" | "CANCEL";

export interface ShiftIcsPayloadEntry {
  shift_id: string;
  sequence: number;
  starts_at: string;
  ends_at: string;
}

export interface IcsAttachment {
  filename: string;
  content: string; // base64-encoded RFC 5545 text/calendar
  content_type: string;
}

export interface BuildShiftIcsInput {
  shift: ShiftIcsPayloadEntry;
  method: IcsMethod;
  appBaseUrl: string;
  summary: string;
  description: string;
  location?: string | null;
  manageUrl?: string | null;
  dtstamp?: Date | string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatIcsUtc(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`Invalid timestamp for ICS formatting: ${String(value)}`);
  }
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Folds a single RFC 5545 content line to at most 75 UTF-8 octets per line,
 * continuing with CRLF + single space without splitting multi-byte code points.
 */
export function foldIcsLine(line: string): string {
  const maxOctets = 75;
  if (Buffer.byteLength(line, "utf8") <= maxOctets) {
    return line;
  }

  const lines: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const char of line) {
    const charBytes = Buffer.byteLength(char, "utf8");
    const limit = lines.length === 0 ? maxOctets : maxOctets - 1;
    if (currentBytes + charBytes > limit && current.length > 0) {
      lines.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }

  return lines.join("\r\n");
}

export function getAppDomain(appBaseUrl: string): string {
  try {
    return new URL(appBaseUrl).hostname.toLowerCase();
  } catch {
    return "localhost";
  }
}

export function buildShiftIcs(input: BuildShiftIcsInput): string {
  const domain = getAppDomain(input.appBaseUrl);
  const dtstamp = formatIcsUtc(input.dtstamp ?? new Date());
  const status = input.method === "CANCEL" ? "CANCELLED" : "CONFIRMED";

  const rawLines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AllPolitics//Volunteer Events//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${input.method}`,
    "BEGIN:VEVENT",
    `UID:${input.shift.shift_id}@${domain}`,
    `SEQUENCE:${input.shift.sequence}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${formatIcsUtc(input.shift.starts_at)}`,
    `DTEND:${formatIcsUtc(input.shift.ends_at)}`,
    `SUMMARY:${escapeIcsText(input.summary)}`,
    `DESCRIPTION:${escapeIcsText(input.description)}`,
    ...(input.location ? [`LOCATION:${escapeIcsText(input.location)}`] : []),
    ...(input.manageUrl ? [`URL:${input.manageUrl}`] : []),
    `STATUS:${status}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return `${rawLines.map(foldIcsLine).join("\r\n")}\r\n`;
}

export interface BuildOutboxIcsAttachmentsInput {
  kind: string;
  icsMethod: IcsMethod;
  shifts: ReadonlyArray<ShiftIcsPayloadEntry>;
  cancelledShifts?: ReadonlyArray<ShiftIcsPayloadEntry>;
  appBaseUrl: string;
  eventTitle: string;
  orgName: string;
  location?: string | null;
  joinUrl?: string | null;
  manageUrl?: string | null;
  dtstamp?: Date | string;
}

export function buildOutboxIcsAttachments(
  input: BuildOutboxIcsAttachmentsInput,
): IcsAttachment[] {
  const attachments: IcsAttachment[] = [];

  const activeDescriptionParts = [`${input.orgName} — ${input.eventTitle}`];
  if (input.location) {
    activeDescriptionParts.push(`Location: ${input.location}`);
  }
  if (input.joinUrl) {
    activeDescriptionParts.push(`Join link: ${input.joinUrl}`);
  }
  if (input.manageUrl) {
    activeDescriptionParts.push(`Manage RSVP: ${input.manageUrl}`);
  }
  const activeDescription = activeDescriptionParts.join("\n");

  for (const shift of input.shifts) {
    const ics = buildShiftIcs({
      shift,
      method: input.icsMethod,
      appBaseUrl: input.appBaseUrl,
      summary:
        input.icsMethod === "CANCEL"
          ? `CANCELLED: ${input.eventTitle}`
          : input.eventTitle,
      description:
        input.icsMethod === "CANCEL"
          ? `This shift has been cancelled.\n${input.orgName} — ${input.eventTitle}`
          : activeDescription,
      location: input.icsMethod === "CANCEL" ? null : input.location,
      manageUrl: input.manageUrl,
      dtstamp: input.dtstamp,
    });

    attachments.push({
      filename: `shift-${shift.shift_id}.ics`,
      content: Buffer.from(ics, "utf8").toString("base64"),
      content_type: `text/calendar; charset=utf-8; method=${input.icsMethod}`,
    });
  }

  if (input.kind === "rsvp_changed" && input.cancelledShifts?.length) {
    for (const shift of input.cancelledShifts) {
      const ics = buildShiftIcs({
        shift,
        method: "CANCEL",
        appBaseUrl: input.appBaseUrl,
        summary: `CANCELLED: ${input.eventTitle}`,
        description: `You have been removed from this shift.\n${input.orgName} — ${input.eventTitle}`,
        location: null,
        manageUrl: input.manageUrl,
        dtstamp: input.dtstamp,
      });

      attachments.push({
        filename: `shift-${shift.shift_id}-cancel.ics`,
        content: Buffer.from(ics, "utf8").toString("base64"),
        content_type: "text/calendar; charset=utf-8; method=CANCEL",
      });
    }
  }

  return attachments;
}
