/**
 * Pure UI formatting and WCAG contrast helpers (zero external dependencies).
 */

function linearizeChannel(srgb: number): number {
  const c = srgb / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Returns WCAG-accessible foreground text color ("#FFFFFF" or "#1B1426")
 * for a given #RRGGBB background color.
 */
export function getContrastInk(hexColor: string): "#FFFFFF" | "#1B1426" {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hexColor.trim());
  if (!match || !match[1]) {
    return "#FFFFFF";
  }
  const hex = match[1];
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);

  const luminance =
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b);

  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithInk = (luminance + 0.05) / (0.008568 + 0.05);
  return contrastWithWhite >= contrastWithInk ? "#FFFFFF" : "#1B1426";
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  canvass: "Canvass",
  phonebank: "Phonebank",
  meeting: "Meeting",
  training: "Training",
  fundraiser: "Fundraiser",
  other: "Community Event",
};

export function formatEventTypeLabel(value: string): string {
  return EVENT_TYPE_LABELS[value] ?? value.replace(/_/g, " ");
}

const LOCATION_TYPE_LABELS: Record<string, string> = {
  in_person: "In Person",
  virtual: "Virtual",
  hybrid: "Hybrid",
};

export function formatLocationTypeLabel(value: string): string {
  return LOCATION_TYPE_LABELS[value] ?? value.replace(/_/g, " ");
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
