/**
 * D7: Canonical semantic status badge map across Calling, Broadcasts, Events,
 * and People. User-facing labels strictly use US spelling ("Canceled") while
 * matching existing DB enum keys ("cancelled").
 */
export type SemanticStatusKey =
  | "active"
  | "published"
  | "sent"
  | "confirmed"
  | "attended"
  | "paused"
  | "queued"
  | "pending"
  | "waitlisted"
  | "sending"
  | "leased"
  | "invited"
  | "draft"
  | "completed"
  | "archived"
  | "skipped"
  | "no_show"
  | "cancelled"
  | "failed"
  | "suspended"
  | "do_not_call"
  | "dnc_suppressed";

export interface StatusToken {
  label: string;
  badgeClass: string;
  dotClass: string;
}

const EMERALD_TOKEN = {
  badgeClass: "border-emerald-300 bg-emerald-50 text-emerald-900",
  dotClass: "bg-emerald-600",
};

const AMBER_TOKEN = {
  badgeClass: "border-amber-300 bg-amber-50 text-amber-950",
  dotClass: "bg-amber-500",
};

const PLUM_TOKEN = {
  badgeClass:
    "border-[var(--brand-border-strong)] bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
  dotClass: "bg-[var(--brand-primary)]",
};

const NEUTRAL_TOKEN = {
  badgeClass: "border-neutral-300 bg-neutral-100 text-neutral-700",
  dotClass: "bg-neutral-500",
};

const DANGER_TOKEN = {
  badgeClass: "border-red-300 bg-red-50 text-red-900",
  dotClass: "bg-red-600",
};

export const STATUS_BADGE_TOKENS: Record<SemanticStatusKey, StatusToken> = {
  active: { label: "Active", ...EMERALD_TOKEN },
  published: { label: "Published", ...EMERALD_TOKEN },
  sent: { label: "Sent", ...EMERALD_TOKEN },
  confirmed: { label: "Confirmed", ...EMERALD_TOKEN },
  attended: { label: "Attended", ...EMERALD_TOKEN },

  paused: { label: "Paused", ...AMBER_TOKEN },
  queued: { label: "Queued", ...AMBER_TOKEN },
  pending: { label: "Pending", ...AMBER_TOKEN },
  waitlisted: { label: "Waitlisted", ...AMBER_TOKEN },

  sending: { label: "Sending", ...PLUM_TOKEN },
  leased: { label: "In Progress", ...PLUM_TOKEN },
  invited: { label: "Invited", ...PLUM_TOKEN },

  draft: { label: "Draft", ...NEUTRAL_TOKEN },
  completed: { label: "Completed", ...NEUTRAL_TOKEN },
  archived: { label: "Archived", ...NEUTRAL_TOKEN },
  skipped: { label: "Skipped", ...NEUTRAL_TOKEN },
  no_show: { label: "No-Show", ...NEUTRAL_TOKEN },

  cancelled: { label: "Canceled", ...DANGER_TOKEN },
  failed: { label: "Failed", ...DANGER_TOKEN },
  suspended: { label: "Suspended", ...DANGER_TOKEN },
  do_not_call: { label: "Do Not Call", ...DANGER_TOKEN },
  dnc_suppressed: { label: "Do Not Contact", ...DANGER_TOKEN },
};

export function getStatusToken(status: string): StatusToken {
  const normalized = status.trim().toLowerCase();
  if (normalized in STATUS_BADGE_TOKENS) {
    return STATUS_BADGE_TOKENS[normalized as SemanticStatusKey];
  }
  const fallbackLabel = normalized
    ? normalized
        .replaceAll("_", " ")
        .replace(/\bcancelled\b/gi, "Canceled")
        .replace(/\b\w/g, (ch) => ch.toUpperCase())
    : "Unknown";
  return { label: fallbackLabel, ...NEUTRAL_TOKEN };
}
