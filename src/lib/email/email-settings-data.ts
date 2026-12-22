import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  DEFAULT_EMAIL_TEMPLATES,
  EDITABLE_TEMPLATE_KEYS,
  TEMPLATE_METADATA,
  ALLOWED_TEMPLATE_TOKENS,
  type EditableTemplateKey,
} from "@/lib/email/template-renderer";

export interface MergedOrgEmailTemplate {
  key: EditableTemplateKey;
  label: string;
  category: string;
  isCustomized: boolean;
  subjectTemplate: string;
  bodyTemplate: string;
  defaultSubjectTemplate: string;
  defaultBodyTemplate: string;
  allowedTokens: readonly string[];
  systemBlocks: readonly string[];
  updatedAt: string | null;
}

export interface OrgEmailSettingsData {
  postShiftFollowupsEnabled: boolean;
  weeklyDigestEnabled: boolean;
  timezone: string;
  contactEmail: string;
  contactEmailSuppressed: boolean;
}

export async function loadMergedOrgEmailTemplates(
  orgId: string,
): Promise<MergedOrgEmailTemplate[]> {
  const admin = createSupabaseAdminClient();
  const { data: rows, error } = await admin
    .from("org_email_templates")
    .select("template_key, subject_template, body_template, updated_at")
    .eq("org_id", orgId);

  if (error) {
    throw new Error(`Failed to load email templates: ${error.message}`);
  }

  const overrideMap = new Map(
    (rows ?? []).map((r) => [r.template_key, r]),
  );

  return EDITABLE_TEMPLATE_KEYS.map((key) => {
    const meta = TEMPLATE_METADATA[key];
    const defaults = DEFAULT_EMAIL_TEMPLATES[key];
    const custom = overrideMap.get(key);
    return {
      key,
      label: meta.label,
      category: meta.category,
      isCustomized: Boolean(custom),
      subjectTemplate: custom?.subject_template ?? defaults.subjectTemplate,
      bodyTemplate: custom?.body_template ?? defaults.bodyTemplate,
      defaultSubjectTemplate: defaults.subjectTemplate,
      defaultBodyTemplate: defaults.bodyTemplate,
      allowedTokens: ALLOWED_TEMPLATE_TOKENS[key],
      systemBlocks: meta.systemBlocks,
      updatedAt: custom?.updated_at ?? null,
    };
  });
}

export async function loadOrgEmailSettings(org: {
  id: string;
  timezone: string;
}): Promise<OrgEmailSettingsData | null> {
  const admin = createSupabaseAdminClient();
  const { data: settings, error } = await admin
    .from("org_private_settings")
    .select("contact_email, post_shift_followups_enabled, weekly_digest_enabled")
    .eq("org_id", org.id)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load email settings: ${error.message}`);
  }
  if (!settings) {
    return null;
  }

  const contactEmail = settings.contact_email ?? "";
  const normalizedContact = contactEmail.trim().toLowerCase();
  let contactEmailSuppressed = false;

  if (normalizedContact) {
    const { data: suppression } = await admin
      .from("email_suppressions")
      .select("email")
      .eq("email", normalizedContact)
      .maybeSingle();
    contactEmailSuppressed = Boolean(suppression);
  }

  return {
    postShiftFollowupsEnabled: settings.post_shift_followups_enabled,
    weeklyDigestEnabled: settings.weekly_digest_enabled,
    timezone: org.timezone,
    contactEmail,
    contactEmailSuppressed,
  };
}
