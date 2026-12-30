import { z } from "zod";
import { hasAccessibleBrandSurfaceContrast } from "@/lib/ui/format";

export const RESERVED_ORG_SLUGS = new Set([
  "admin",
  "app",
  "api",
  "auth",
  "login",
  "logout",
  "m",
  "manage",
  "unsubscribe",
  "health",
  "webhooks",
  "events",
  "public",
  "static",
  "assets",
  "_next",
  "robots",
  "sitemap",
  "www",
  "mail",
  "me",
  "docs",
  "contact",
  "privacy",
  "terms",
  "h",
  "taro",
  "request-access",
  "get-started",
]);

const SLUG_FORMAT_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const TOTP_CODE_REGEX = /^\d{6}$/;

const VALID_TIMEZONES = new Set(Intl.supportedValuesOf("timeZone"));

export const orgSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    SLUG_FORMAT_REGEX,
    "Handle must be 3–63 lowercase letters, digits, or hyphens, starting and ending with a letter or digit.",
  )
  .refine((slug) => !slug.startsWith("xn--"), {
    message: "This handle format is not allowed.",
  })
  .refine((slug) => !RESERVED_ORG_SLUGS.has(slug), {
    message: "This handle is reserved and cannot be used.",
  });

export const brandColorSchema = z
  .string()
  .trim()
  .regex(HEX_COLOR_REGEX, "Brand color must be a 6-digit hex code (e.g. #5B3E8C)")
  .transform((value) => value.toUpperCase())
  .refine((value) => hasAccessibleBrandSurfaceContrast(value), {
    message:
      "Choose a darker brand color so public headers and buttons stay clearly visible against light backgrounds.",
  });

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, "Time zone is required")
  .refine((tz) => VALID_TIMEZONES.has(tz), {
    message: "Please choose a valid time zone (for example, Eastern Time).",
  });

export const optionalHttpsUrlSchema = z
  .union([z.string().max(2048, "URL is too long"), z.null(), z.undefined()])
  .transform((value) => {
    if (value === null || value === undefined) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine(
    (value) => {
      if (value === null) {
        return true;
      }
      if (!value.startsWith("https://")) {
        return false;
      }
      try {
        const parsed = new URL(value);
        return parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "URL must start with https:// and be valid" },
  );

export const emailSchema = z
  .string()
  .trim()
  .max(254, "Email address is too long")
  .toLowerCase()
  .email("Must be a valid email address");

export const orgRoleSchema = z.enum(["admin", "organizer"]);
export const orgStatusSchema = z.enum(["active", "suspended"]);

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(TOTP_CODE_REGEX, "Verification code must be 6 digits");

export const createOrgSchema = z.object({
  name: z.string().trim().min(2, "Organization name must be at least 2 characters").max(120),
  slug: orgSlugSchema,
  brand_color: brandColorSchema.default("#5B3E8C"),
  timezone: timezoneSchema,
  contact_email: emailSchema,
  first_admin_email: emailSchema,
  logo_url: optionalHttpsUrlSchema.optional().default(null),
  external_donate_url: optionalHttpsUrlSchema.optional().default(null),
});

export const updateOrgSettingsSchema = z.object({
  name: z.string().trim().min(2, "Organization name must be at least 2 characters").max(120),
  brand_color: brandColorSchema,
  timezone: timezoneSchema,
  contact_email: emailSchema,
  logo_url: optionalHttpsUrlSchema.optional().default(null),
  external_donate_url: optionalHttpsUrlSchema.optional().default(null),
  paid_for_by: z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((val) => val === undefined || val === null || val.length <= 200, {
      message: "Paid for by disclosure must be 200 characters or fewer.",
    }),
  mailing_address: z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((val) => val === undefined || val === null || val.length <= 300, {
      message: "Mailing address must be 300 characters or fewer.",
    }),
});

export const inviteMemberSchema = z.object({
  email: emailSchema,
  role: orgRoleSchema,
});

export const updateMemberRoleSchema = z.object({
  role: orgRoleSchema,
});

export const deleteOrgSchema = z.object({
  confirm_slug: z.string().trim().min(1, "Confirmation slug is required"),
});

export const updateOrgStatusSchema = z.object({
  status: orgStatusSchema,
});

/**
 * Accepts only strict normalized same-origin relative paths (prevents open redirects,
 * protocol-relative URLs, backslash bypasses, and percent-encoded separator tricks).
 */
export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback = "/app",
): string {
  if (!raw) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(trimmed) ||
    /%2f|%5c/i.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "https://taro.invalid");
    if (
      parsed.origin !== "https://taro.invalid" ||
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//")
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
