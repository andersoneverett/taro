import { createHash } from "node:crypto";
import { z } from "zod";
import { emailSchema, orgSlugSchema } from "@/lib/validation/org";

export const ORG_TYPES = [
  "local_race",
  "county_state_race",
  "issue_advocacy",
  "neighborhood_civic",
  "coalition_union",
  "other",
] as const;

export const TEAM_SIZES = [
  "solo",
  "2_5",
  "6_15",
  "16_50",
  "50_plus",
] as const;

export const selfServeSignupSchema = z
  .object({
    client_request_id: z
      .string({ message: "Request ID is required." })
      .trim()
      .min(8, "Request ID is too short.")
      .max(128, "Request ID is too long."),
    email: emailSchema,
    org_name: z
      .string({ message: "Campaign or group name is required." })
      .trim()
      .min(2, "Name must be at least 2 characters.")
      .max(120, "Name must be 120 characters or fewer."),
    slug: orgSlugSchema,
    org_type: z.enum(ORG_TYPES).nullable().optional().default(null),
    team_size: z.enum(TEAM_SIZES).nullable().optional().default(null),
    seed_sample_data: z.boolean().optional().default(true),
    turnstile_token: z
      .string({ message: "Please complete the verification check." })
      .trim()
      .min(1, "Please complete the verification check.")
      .max(4096),
    website: z.string().max(500).optional(),
    company: z.string().max(500).optional(),
  })
  .strict();

export const provisionSignupSchema = z
  .object({
    pending_signup_id: z.string().uuid("Invalid pending signup ID."),
    client_request_id: z.string().trim().min(8).max(128),
    payload_hash: z.string().trim().min(16).max(128),
  })
  .strict();

export function hashSignupEmail(email: string, salt: string): string {
  return createHash("sha256")
    .update(`${salt}:signup_email:${email.trim().toLowerCase()}`, "utf8")
    .digest("hex");
}

export function computeSignupPayloadHash(input: {
  org_name: string;
  slug: string;
  org_type: string | null;
  team_size: string | null;
  seed_sample_data: boolean;
}): string {
  const canonical = JSON.stringify({
    org_name: input.org_name.trim(),
    slug: input.slug.trim().toLowerCase(),
    org_type: input.org_type ?? null,
    team_size: input.team_size ?? null,
    seed_sample_data: Boolean(input.seed_sample_data),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
