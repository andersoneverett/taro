const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const INJECTION_CHAR_RE = /[;,#*?/\\]/;
const EXTENSION_SUFFIX_RE = /(?:\s*(?:ext\.?|extension|x)\s*\d+)$/i;
const FORMATTING_CHARS_RE = /[\s().-]+/g;
const TEN_ASCII_DIGITS_RE = /^[0-9]{10}$/;
const VALID_TEL_NUMBER_RE = /^(?:\+[0-9]{7,15}|[0-9]{7,15})$/;

/**
 * Normalizes a raw phone string into a safe `tel:` href per Batch C2 spec v1.1 §4.
 * Rejects control characters, dial-string/URI injection chars, and non-phone text.
 * Prefixes `+1` for 10-digit US numbers without a leading `+`.
 */
export function sanitizePhoneForTelHref(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") {
    return null;
  }

  if (CONTROL_CHAR_RE.test(raw) || INJECTION_CHAR_RE.test(raw)) {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const withoutExt = trimmed.replace(EXTENSION_SUFFIX_RE, "").trim();
  if (!withoutExt) {
    return null;
  }

  const stripped = withoutExt.replace(FORMATTING_CHARS_RE, "");
  const normalized = TEN_ASCII_DIGITS_RE.test(stripped)
    ? `+1${stripped}`
    : stripped;

  if (!VALID_TEL_NUMBER_RE.test(normalized)) {
    return null;
  }

  return `tel:${normalized}`;
}
