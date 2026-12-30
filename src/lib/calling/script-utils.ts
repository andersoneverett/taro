import type { KeyboardEvent } from "react";
import type { CallDisposition, CallMode } from "@/lib/validation/calling";

export interface ScriptMergeVariable {
  token: string;
  label: string;
  fallback: string;
}

export const SCRIPT_MERGE_VARIABLES: ReadonlyArray<ScriptMergeVariable> = [
  { token: "{{first_name}}", label: "First name", fallback: "there" },
  { token: "{{last_name}}", label: "Last name", fallback: "" },
  { token: "{{org_name}}", label: "Campaign", fallback: "our campaign" },
  { token: "{{caller_name}}", label: "Caller name", fallback: "a volunteer" },
  { token: "{{event_title}}", label: "Event title", fallback: "our next event" },
  {
    token: "{{next_shift_date}}",
    label: "Next shift date",
    fallback: "this weekend",
  },
  { token: "{{donate_url}}", label: "Donate link", fallback: "" },
];

export const STARTER_SCRIPTS: Record<
  CallMode,
  { title: string; body: string }
> = {
  volunteer_recruitment: {
    title: "Volunteer Recruitment Starter",
    body: [
      "Hi {{first_name}}, this is {{caller_name}} calling with {{org_name}}!",
      "",
      "We're getting neighbors together for {{event_title}} on {{next_shift_date}}, and we'd love to have you join us — even for a single shift.",
      "",
      "Can I count you in? I can book your spot right now and send a calendar invite to your email.",
    ].join("\n"),
  },
  call_time: {
    title: "Call Time Starter",
    body: [
      "Hi {{first_name}}, this is {{caller_name}} calling for {{org_name}}.",
      "",
      "Thank you so much for standing with us! We're raising grassroots support to reach more neighbors this month.",
      "",
      "Would you consider pitching in $50 today? If it's easier, I can text or email you our secure link: {{donate_url}}",
    ].join("\n"),
  },
};

export interface ScriptTemplateContext {
  first_name?: string | null;
  last_name?: string | null;
  org_name?: string | null;
  caller_name?: string | null;
  event_title?: string | null;
  next_shift_date?: string | null;
  donate_url?: string | null;
}

export function renderScriptTemplate(
  template: string,
  context: ScriptTemplateContext,
): string {
  if (!template) return "";
  const rawDonate = context.donate_url?.trim() ?? "";
  const safeDonate = rawDonate.startsWith("https://") ? rawDonate : "";

  const replacements: Record<string, string> = {
    first_name: context.first_name?.trim() || "there",
    last_name: context.last_name?.trim() || "",
    org_name: context.org_name?.trim() || "our campaign",
    caller_name: context.caller_name?.trim() || "a volunteer",
    event_title: context.event_title?.trim() || "our next event",
    next_shift_date: context.next_shift_date?.trim() || "this weekend",
    donate_url: safeDonate,
  };

  return template.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (match, key: string) => {
    const lower = key.toLowerCase();
    if (lower in replacements) {
      return replacements[lower]!;
    }
    // Preserve unknown variables so detectUnresolvedPlaceholders flags them clearly.
    return match;
  });
}

/**
 * Detects unresolved {{variable}} tokens or bracketed [Placeholder] markers
 * so callers and broadcast editors catch unedited placeholders before sending.
 */
export function detectUnresolvedPlaceholders(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  const curlyRe = /\{\{[^}]{1,64}\}\}/g;
  for (const m of text.matchAll(curlyRe)) {
    found.add(m[0]);
  }
  const bracketRe = /\[([A-Za-z][A-Za-z0-9\s/_-]{1,48})\]/g;
  for (const m of text.matchAll(bracketRe)) {
    const full = m[0];
    // Ignore Markdown links like [label](https://...)
    const afterIndex = (m.index ?? 0) + full.length;
    if (text[afterIndex] === "(") continue;
    found.add(full);
  }
  return [...found];
}

/**
 * C1 Blocker Fix: Prevents accidental implicit Enter-key form submission
 * strictly on <select> controls (ignoring IME composition events).
 * Preserves normal keyboard/assistive-technology submit on <input> and <button>.
 */
export function preventEnterSubmitOnSelect(
  event: Pick<KeyboardEvent<HTMLElement>, "key" | "preventDefault"> & {
    currentTarget?: { tagName?: string } | null;
    target?: EventTarget | { tagName?: string } | null;
    isComposing?: boolean;
    nativeEvent?: { isComposing?: boolean } | null;
  },
): void {
  if (event.isComposing || event.nativeEvent?.isComposing) {
    return;
  }
  if (event.key !== "Enter") {
    return;
  }
  const currentTag = event.currentTarget?.tagName?.toUpperCase();
  const targetTag =
    event.target && "tagName" in event.target
      ? String(event.target.tagName).toUpperCase()
      : "";
  if (currentTag === "SELECT" || targetTag === "SELECT") {
    event.preventDefault();
  }
}

/**
 * Tightening #2: Keeps only an optional leading '+' and ASCII digits for sms: URIs.
 */
export function sanitizeSmsPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 0) return null;
  return hasPlus ? `+${digits}` : digits;
}

export function buildSmsHref(
  phone: string | null | undefined,
  message: string,
): string | null {
  const cleanPhone = sanitizeSmsPhone(phone);
  if (!cleanPhone) return null;
  return `sms:${cleanPhone}?&body=${encodeURIComponent(message)}`;
}

export function buildFollowUpTextTemplate(params: {
  mode: CallMode;
  firstName: string;
  orgName: string;
  eventTitle?: string | null;
  nextShiftDate?: string | null;
  donateUrl?: string | null;
  disposition: CallDisposition | null;
}): string {
  const first = params.firstName.trim() || "there";
  if (params.mode === "call_time") {
    const safeDonate =
      params.donateUrl && params.donateUrl.startsWith("https://")
        ? ` Here's our secure link: ${params.donateUrl}`
        : "";
    return `Hi ${first}, thanks so much for supporting ${params.orgName}!${safeDonate}`;
  }
  const eventLabel = params.eventTitle?.trim() || "our upcoming volunteer event";
  const when = params.nextShiftDate?.trim()
    ? ` (${params.nextShiftDate.trim()})`
    : "";
  if (params.disposition === "left_voicemail" || params.disposition === "no_answer") {
    return `Hi ${first}, sorry I missed you! Calling with ${params.orgName} to invite you to ${eventLabel}${when}. Reply anytime if you'd like to grab a shift!`;
  }
  if (params.disposition === null) {
    return `Hi ${first}, calling with ${params.orgName} about ${eventLabel}${when}. Reply anytime if you have questions or want to join us!`;
  }
  return `Hi ${first}, great connecting with you for ${params.orgName}! Looking forward to seeing you at ${eventLabel}${when}.`;
}

const GENERIC_EMAIL_PREFIXES = new Set([
  "admin",
  "info",
  "hello",
  "team",
  "contact",
  "support",
  "demo",
  "organizer",
  "office",
  "campaign",
  "noreply",
  "no-reply",
]);

/**
 * Resolves a human caller name for call scripts without ever leaking literal
 * generic prefixes like "admin" from "admin@campaign.org".
 */
export function resolveCallerDisplayName(params: {
  userMetadata?: Record<string, unknown> | null;
  email?: string | null;
}): string {
  const metaFull =
    typeof params.userMetadata?.full_name === "string"
      ? params.userMetadata.full_name.trim()
      : "";
  const metaName =
    typeof params.userMetadata?.name === "string"
      ? params.userMetadata.name.trim()
      : "";
  const fromMeta = metaFull || metaName;
  if (fromMeta) return fromMeta;

  const localPart = (params.email ?? "").split("@")[0]?.trim() ?? "";
  if (!localPart) return "a campaign volunteer";
  if (GENERIC_EMAIL_PREFIXES.has(localPart.toLowerCase())) {
    return "a campaign volunteer";
  }

  const formatted = localPart
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");

  if (!formatted || GENERIC_EMAIL_PREFIXES.has(formatted.toLowerCase())) {
    return "a campaign volunteer";
  }
  return formatted;
}

export interface CallDraftState {
  disposition: CallDisposition | null;
  notes: string;
  callbackAt: string;
  selectedShiftId: string;
  pledgeDollars: string;
}

function draftStorageKey(sessionId: string, queueItemId: string): string {
  return `taro_call_draft:${sessionId}:${queueItemId}`;
}

export function readCallDraft(
  sessionId: string,
  queueItemId: string,
  storage?: Pick<Storage, "getItem">,
): CallDraftState | null {
  try {
    const store =
      storage ??
      (typeof window !== "undefined" ? window.sessionStorage : undefined);
    if (!store) return null;
    const raw = store.getItem(draftStorageKey(sessionId, queueItemId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CallDraftState>;
    return {
      disposition:
        typeof parsed.disposition === "string"
          ? (parsed.disposition as CallDisposition)
          : null,
      notes: typeof parsed.notes === "string" ? parsed.notes : "",
      callbackAt: typeof parsed.callbackAt === "string" ? parsed.callbackAt : "",
      selectedShiftId:
        typeof parsed.selectedShiftId === "string" ? parsed.selectedShiftId : "",
      pledgeDollars:
        typeof parsed.pledgeDollars === "string" ? parsed.pledgeDollars : "",
    };
  } catch {
    return null;
  }
}

export function writeCallDraft(
  sessionId: string,
  queueItemId: string,
  draft: CallDraftState,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    const store =
      storage ??
      (typeof window !== "undefined" ? window.sessionStorage : undefined);
    if (!store) return;
    store.setItem(draftStorageKey(sessionId, queueItemId), JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function clearCallDraft(
  sessionId: string,
  queueItemId: string,
  storage?: Pick<Storage, "removeItem">,
): void {
  try {
    const store =
      storage ??
      (typeof window !== "undefined" ? window.sessionStorage : undefined);
    if (!store) return;
    store.removeItem(draftStorageKey(sessionId, queueItemId));
  } catch {
    // Ignore storage errors.
  }
}
