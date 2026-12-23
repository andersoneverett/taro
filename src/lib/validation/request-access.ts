import { z } from "zod";

export const requestAccessSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Please enter your name (at least 2 characters).")
    .max(120, "Name must be 120 characters or fewer."),
  email: z
    .string()
    .trim()
    .max(254, "Email address is too long.")
    .toLowerCase()
    .email("Please enter a valid email address."),
  organization: z
    .string()
    .trim()
    .min(2, "Please enter your campaign or organization name.")
    .max(160, "Organization name must be 160 characters or fewer."),
  race_or_office: z
    .string()
    .trim()
    .max(160, "Race or office must be 160 characters or fewer.")
    .optional()
    .default(""),
  message: z
    .string()
    .trim()
    .max(2000, "Message must be 2,000 characters or fewer.")
    .optional()
    .default(""),
  turnstile_token: z.string().trim().max(4096).optional().default(""),
});

export type RequestAccessInput = z.infer<typeof requestAccessSchema>;
