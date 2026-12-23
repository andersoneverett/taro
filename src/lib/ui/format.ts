/**
 * Pure UI formatting, enum label maps, timezone labels, and WCAG contrast helpers
 * (zero external dependencies).
 */

function linearizeChannel(srgb: number): number {
  const c = srgb / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hexColor: string): number | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hexColor.trim());
  if (!match || !match[1]) {
    return null;
  }
  const hex = match[1];
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);

  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

/**
 * Computes WCAG 2.1 contrast ratio (1..21) between two #RRGGBB colors.
 */
export function getContrastRatio(hexA: string, hexB: string): number {
  const lumA = getRelativeLuminance(hexA);
  const lumB = getRelativeLuminance(hexB);
  if (lumA === null || lumB === null) {
    return 1;
  }
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Returns WCAG-accessible foreground text color ("#FFFFFF" or "#1B1426")
 * for a given #RRGGBB background color.
 */
export function getContrastInk(hexColor: string): "#FFFFFF" | "#1B1426" {
  const luminance = getRelativeLuminance(hexColor);
  if (luminance === null) {
    return "#FFFFFF";
  }

  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithInk = (luminance + 0.05) / (0.008568 + 0.05);
  return contrastWithWhite >= contrastWithInk ? "#FFFFFF" : "#1B1426";
}

/**
 * Ensures an organization's brand color has at least 3:1 non-text contrast
 * against white (#FFFFFF) and 4.5:1 text contrast against its paired ink
 * so headers, badges, and buttons are never pale or invisible.
 */
export function hasAccessibleBrandSurfaceContrast(hexColor: string): boolean {
  const surfaceContrast = getContrastRatio(hexColor, "#FFFFFF");
  const ink = getContrastInk(hexColor);
  const textContrast = getContrastRatio(hexColor, ink);
  return surfaceContrast >= 3.0 && textContrast >= 4.5;
}

function titleizeFallback(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function pluralize(
  count: number,
  singular: string,
  plural?: string,
): string {
  return count === 1 ? singular : (plural ?? `${singular}s`);
}

export const EVENT_TYPE_LABELS: Record<string, string> = {
  canvass: "Canvass",
  phonebank: "Phonebank",
  meeting: "Meeting",
  training: "Training",
  fundraiser: "Fundraiser",
  other: "Community Event",
};

export function formatEventTypeLabel(value: string): string {
  return EVENT_TYPE_LABELS[value] ?? titleizeFallback(value);
}

export const LOCATION_TYPE_LABELS: Record<string, string> = {
  in_person: "In Person",
  virtual: "Virtual",
  hybrid: "Hybrid",
};

export function formatLocationTypeLabel(value: string): string {
  return LOCATION_TYPE_LABELS[value] ?? titleizeFallback(value);
}

export const EVENT_VISIBILITY_LABELS: Record<string, string> = {
  public: "Public",
  unlisted: "Unlisted (link only)",
};

export function formatEventVisibilityLabel(value: string): string {
  return EVENT_VISIBILITY_LABELS[value] ?? titleizeFallback(value);
}

export const EVENT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  published: "Published",
  cancelled: "Canceled",
  canceled: "Canceled",
};

export function formatEventStatusLabel(value: string): string {
  return EVENT_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const SHIFT_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  cancelled: "Canceled",
  canceled: "Canceled",
};

export function formatShiftStatusLabel(value: string): string {
  return SHIFT_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const RSVP_STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  attended: "Attended",
  no_show: "No-Show",
  cancelled: "Canceled",
  canceled: "Canceled",
};

export function formatRsvpStatusLabel(value: string): string {
  return RSVP_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const SESSION_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  active: "Active",
  paused: "Paused",
  closed: "Closed",
};

export function formatSessionStatusLabel(value: string): string {
  return SESSION_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const SESSION_TYPE_LABELS: Record<string, string> = {
  recruitment: "Volunteer Recruitment",
  call_time: "Candidate Call Time",
};

export function formatSessionTypeLabel(value: string): string {
  return SESSION_TYPE_LABELS[value] ?? titleizeFallback(value);
}

export const MEMBER_ROLE_LABELS: Record<string, string> = {
  admin: "Admin",
  organizer: "Organizer",
  platform_admin: "Platform Admin",
};

export function formatMemberRoleLabel(value: string): string {
  return MEMBER_ROLE_LABELS[value] ?? titleizeFallback(value);
}

export const ORG_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  suspended: "Suspended",
};

export function formatOrgStatusLabel(value: string): string {
  return ORG_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const PIPELINE_STAGE_LABELS: Record<string, string> = {
  prospect: "Prospect",
  contacted: "Contacted",
  confirmed: "Committed",
  active: "Active",
  leader: "Captain / Leader",
  lapsed: "Lapsed",
};

export function formatPipelineStageLabel(value: string): string {
  return PIPELINE_STAGE_LABELS[value] ?? titleizeFallback(value);
}

export const CALL_DISPOSITION_LABELS: Record<string, string> = {
  answered_rsvp: "Signed up for shift",
  answered_pledged: "Pledged",
  answered_interested: "Interested",
  answered_not_interested: "Not interested",
  answered_callback: "Callback requested",
  answered_declined: "Declined",
  left_voicemail: "Left voicemail",
  no_answer: "No answer",
  busy: "Busy",
  wrong_number: "Wrong number",
  disconnected: "Disconnected",
  do_not_call: "Do not call",
};

export function formatCallDispositionLabel(value: string): string {
  return CALL_DISPOSITION_LABELS[value] ?? titleizeFallback(value);
}

export const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  donation: "Donation",
  pledge: "Pledge",
  yard_sign: "Yard Sign",
  house_party: "House Party",
  endorsement: "Endorsement",
  phone_call: "Phone Call",
  canvass: "Canvass",
  text: "Text Message",
  email: "Email",
  note: "Note",
  other: "Other",
};

export function formatActivityTypeLabel(value: string): string {
  return ACTIVITY_TYPE_LABELS[value] ?? titleizeFallback(value);
}

export const ACTIVITY_STATUS_LABELS: Record<string, string> = {
  completed: "Completed",
  planned: "Planned",
  cancelled: "Canceled",
  canceled: "Canceled",
};

export function formatActivityStatusLabel(value: string): string {
  return ACTIVITY_STATUS_LABELS[value] ?? titleizeFallback(value);
}

export const COMMON_TIMEZONES: ReadonlyArray<{ value: string; label: string }> =
  [
    { value: "America/New_York", label: "Eastern Time (ET)" },
    { value: "America/Chicago", label: "Central Time (CT)" },
    { value: "America/Denver", label: "Mountain Time (MT)" },
    { value: "America/Phoenix", label: "Arizona Time (MST)" },
    { value: "America/Los_Angeles", label: "Pacific Time (PT)" },
    { value: "America/Anchorage", label: "Alaska Time (AKT)" },
    { value: "Pacific/Honolulu", label: "Hawaii Time (HT)" },
    { value: "America/Puerto_Rico", label: "Atlantic Time (AT)" },
    { value: "UTC", label: "UTC" },
  ];

const TIMEZONE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  COMMON_TIMEZONES.map((tz) => [tz.value, tz.label]),
);

export function formatTimezoneLabel(timeZone: string): string {
  const trimmed = timeZone.trim();
  if (TIMEZONE_LABEL_MAP[trimmed]) {
    return TIMEZONE_LABEL_MAP[trimmed];
  }
  const city = trimmed.split("/").pop();
  return city ? city.replace(/_/g, " ") : trimmed;
}

export interface ShiftDateChip {
  month: string;
  day: string;
  weekday: string;
  time: string;
  fullDate: string;
}

export function formatShiftDateChip(
  iso: string,
  timeZone: string,
): ShiftDateChip {
  const date = new Date(iso);
  try {
    return {
      month: new Intl.DateTimeFormat("en-US", {
        timeZone,
        month: "short",
      })
        .format(date)
        .toUpperCase(),
      day: new Intl.DateTimeFormat("en-US", {
        timeZone,
        day: "numeric",
      }).format(date),
      weekday: new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
      }).format(date),
      time: new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour: "numeric",
        minute: "2-digit",
      }).format(date),
      fullDate: new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
      }).format(date),
    };
  } catch {
    return {
      month: "DATE",
      day: "—",
      weekday: "",
      time: date.toISOString().slice(11, 16),
      fullDate: date.toISOString().slice(0, 10),
    };
  }
}

export function formatShiftTimeRange(
  startsAt: string,
  endsAt: string,
  timeZone: string,
): string {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  try {
    const startPart = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(start);
    const endPart = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(end);
    return `${startPart} – ${endPart}`;
  } catch {
    return `${start.toISOString()} – ${end.toISOString()}`;
  }
}

/**
 * Formats E.164 / US 10-digit phone numbers for readable display.
 */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  if (!phone) return "";
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return trimmed;
}

/**
 * Formats an ISO timestamp or YYYY-MM-DD date string as "Dec 23, 2026".
 */
export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    const date = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return trimmed;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

/**
 * Returns a sensible daytime default shift (tomorrow 10:00 AM - 12:00 PM local time)
 * formatted for <input type="datetime-local">.
 */
export function nextSensibleDaytimeShift(now: Date = new Date()): {
  starts_at: string;
  ends_at: string;
} {
  const start = new Date(now.getTime());
  start.setDate(start.getDate() + 1);
  start.setHours(10, 0, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);

  const pad = (n: number) => String(n).padStart(2, "0");
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

  return {
    starts_at: fmt(start),
    ends_at: fmt(end),
  };
}

/**
 * Ensures supporters who have already attended at least one shift are never
 * displayed as "prospect" when their stored pipeline stage hasn't been manually
 * promoted yet.
 */
export function resolveEffectivePipelineStage(
  storedStage: string | null | undefined,
  attendedCount: number,
): string {
  const normalized = (storedStage ?? "prospect").trim().toLowerCase() || "prospect";
  if (normalized === "prospect" && attendedCount > 0) {
    return "active";
  }
  return normalized;
}

/**
 * Formats a supporter's attendance show rate with explicit denominator.
 * Returns null at zero resolved shifts (attended + no-show === 0) so UIs
 * never render a misleading "0%" show rate for brand-new or upcoming volunteers.
 */
export function formatShowRateDisplay(
  attendedCount: number,
  noShowCount: number,
): { value: string; detail: string; shortDetail: string } | null {
  const totalResolved = Math.max(0, attendedCount) + Math.max(0, noShowCount);
  if (totalResolved === 0) {
    return null;
  }
  const pct = Math.round((Math.max(0, attendedCount) / totalResolved) * 100);
  return {
    value: `${pct}%`,
    detail: `${attendedCount} of ${totalResolved} ${pluralize(totalResolved, "shift")}`,
    shortDetail: `${attendedCount}/${totalResolved}`,
  };
}
