/**
 * Zod validation schemas for Batch D editable email templates and automation settings.
 * Governing spec: docs/batch-d-email-templates-and-followups-spec.md (v1.2) Section 7.
 */
import { z } from "zod";
import {
  EDITABLE_TEMPLATE_KEYS,
  validateTemplateTokens,
  type EditableTemplateKey,
} from "@/lib/email/template-renderer";

export const templateKeySchema = z.enum(EDITABLE_TEMPLATE_KEYS);

const subjectBaseSchema = z
  .string()
  .trim()
  .min(1, "Subject template is required.")
  .max(160, "Subject template cannot exceed 160 characters.")
  .refine((value) => !/[\r\n]/.test(value), {
    message: "Subject template must be a single line (no line breaks).",
  });

const bodyBaseSchema = z
  .string()
  .trim()
  .min(1, "Body template is required.")
  .max(4000, "Body template cannot exceed 4,000 characters.");

function addTokenIssues(
  templateKey: EditableTemplateKey,
  field: "subjectTemplate" | "bodyTemplate",
  value: string,
  ctx: z.RefinementCtx,
): void {
  const result = validateTemplateTokens(templateKey, value);
  if (result.ok) {
    return;
  }
  if (result.invalidTokens.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `Unsupported template variable(s) for ${templateKey}: ${result.invalidTokens.map((t) => `{{${t}}}`).join(", ")}.`,
    });
  }
  if (result.hasUnclosedDelimiters) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: "Template contains unclosed or malformed {{ }} delimiters.",
    });
  }
}

export function createUpsertEmailTemplateSchema(
  templateKey: EditableTemplateKey,
) {
  return z
    .object({
      subjectTemplate: subjectBaseSchema,
      bodyTemplate: bodyBaseSchema,
    })
    .superRefine((data, ctx) => {
      addTokenIssues(templateKey, "subjectTemplate", data.subjectTemplate, ctx);
      addTokenIssues(templateKey, "bodyTemplate", data.bodyTemplate, ctx);
    });
}

export function parseUpsertEmailTemplate(
  templateKey: EditableTemplateKey,
  input: unknown,
) {
  return createUpsertEmailTemplateSchema(templateKey).safeParse(input);
}

export const upsertEmailTemplateSchema = z.object({
  subjectTemplate: subjectBaseSchema,
  bodyTemplate: bodyBaseSchema,
});

export const previewEmailTemplateSchema = z
  .object({
    templateKey: templateKeySchema,
    subjectTemplate: subjectBaseSchema,
    bodyTemplate: bodyBaseSchema,
  })
  .superRefine((data, ctx) => {
    addTokenIssues(
      data.templateKey,
      "subjectTemplate",
      data.subjectTemplate,
      ctx,
    );
    addTokenIssues(data.templateKey, "bodyTemplate", data.bodyTemplate, ctx);
  });

export const updateEmailSettingsSchema = z.object({
  postShiftFollowupsEnabled: z.boolean(),
  weeklyDigestEnabled: z.boolean(),
});

export type UpsertEmailTemplatePayload = z.infer<
  typeof upsertEmailTemplateSchema
>;
export type PreviewEmailTemplatePayload = z.infer<
  typeof previewEmailTemplateSchema
>;
export type UpdateEmailSettingsPayload = z.infer<
  typeof updateEmailSettingsSchema
>;
