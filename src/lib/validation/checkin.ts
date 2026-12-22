import { z } from "zod";
import { emailSchema } from "@/lib/validation/org";
import { e164PhoneSchema } from "@/lib/validation/rsvp";

export const updateAttendanceSchema = z.object({
  status: z.enum(["attended", "no_show", "confirmed"]),
});

export const walkInSchema = z.object({
  first_name: z
    .string()
    .trim()
    .min(1, "First name is required")
    .max(80, "First name is too long"),
  last_name: z
    .string()
    .trim()
    .min(1, "Last name is required")
    .max(80, "Last name is too long"),
  email: emailSchema,
  phone: e164PhoneSchema.optional().default(null),
});
