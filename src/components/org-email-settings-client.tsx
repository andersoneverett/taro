"use client";

import { useMemo, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import type {
  MergedOrgEmailTemplate,
  OrgEmailSettingsData,
} from "@/lib/email/email-settings-data";
import type { EditableTemplateKey } from "@/lib/email/template-renderer";
import { formatTimezoneLabel } from "@/lib/ui/format";

interface OrgEmailSettingsClientProps {
  orgSlug: string;
  orgName: string;
  orgTimezone: string;
  isSuspended: boolean;
  role: "admin" | "organizer" | "platform_admin";
  canEdit: boolean;
  initialTemplates: MergedOrgEmailTemplate[];
  initialSettings: OrgEmailSettingsData | null;
}

interface PreviewResult {
  subject: string;
  html: string;
  text: string;
}

export function OrgEmailSettingsClient({
  orgSlug,
  orgName,
  orgTimezone,
  isSuspended,
  role,
  canEdit,
  initialTemplates,
  initialSettings,
}: OrgEmailSettingsClientProps) {
  // Automation settings state
  const [settings, setSettings] = useState<OrgEmailSettingsData | null>(
    initialSettings,
  );
  const [followupsEnabled, setFollowupsEnabled] = useState(
    initialSettings?.postShiftFollowupsEnabled ?? false,
  );
  const [digestEnabled, setDigestEnabled] = useState(
    initialSettings?.weeklyDigestEnabled ?? false,
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsFeedback, setSettingsFeedback] = useState<string | null>(null);

  // Template workspace state
  const [templates, setTemplates] =
    useState<MergedOrgEmailTemplate[]>(initialTemplates);
  const [selectedKey, setSelectedKey] = useState<EditableTemplateKey>(
    initialTemplates[0]?.key ?? "confirm",
  );
  const selected = useMemo(
    () => templates.find((t) => t.key === selectedKey) ?? templates[0]!,
    [templates, selectedKey],
  );

  const [subjectDraft, setSubjectDraft] = useState(
    selected.subjectTemplate,
  );
  const [bodyDraft, setBodyDraft] = useState(selected.bodyTemplate);
  const [activeField, setActiveField] = useState<"subject" | "body">("body");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [resettingTemplate, setResettingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [templateFeedback, setTemplateFeedback] = useState<string | null>(null);

  // Preview state
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewMode, setPreviewMode] = useState<"html" | "text">("html");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  function selectTemplate(key: EditableTemplateKey) {
    const next = templates.find((t) => t.key === key);
    if (!next) return;
    setSelectedKey(key);
    setSubjectDraft(next.subjectTemplate);
    setBodyDraft(next.bodyTemplate);
    setTemplateError(null);
    setTemplateFeedback(null);
    setPreview(null);
    setPreviewError(null);
  }

  function insertVariable(token: string) {
    if (!canEdit) return;
    const snippet = `{{${token}}}`;
    if (activeField === "subject") {
      setSubjectDraft((prev) => `${prev}${snippet}`.slice(0, 160));
    } else {
      setBodyDraft((prev) => `${prev}${snippet}`.slice(0, 4000));
    }
  }

  async function handleSaveSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canEdit || !settings) return;
    setSavingSettings(true);
    setSettingsError(null);
    setSettingsFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/email-settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postShiftFollowupsEnabled: followupsEnabled,
          weeklyDigestEnabled: digestEnabled,
        }),
      });
      const data = (await res.json()) as Partial<OrgEmailSettingsData> & {
        error?: string;
      };
      if (!res.ok) {
        setSettingsError(data.error ?? "Failed to update email settings.");
        return;
      }
      if (
        typeof data.postShiftFollowupsEnabled === "boolean" &&
        typeof data.weeklyDigestEnabled === "boolean"
      ) {
        setSettings(data as OrgEmailSettingsData);
        setFollowupsEnabled(data.postShiftFollowupsEnabled);
        setDigestEnabled(data.weeklyDigestEnabled);
      }
      setSettingsFeedback("Email automation settings saved.");
    } catch {
      setSettingsError("Network error while saving email settings.");
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleSaveTemplate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canEdit) return;
    setSavingTemplate(true);
    setTemplateError(null);
    setTemplateFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/email-templates/${selected.key}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjectTemplate: subjectDraft,
            bodyTemplate: bodyDraft,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        template?: MergedOrgEmailTemplate;
      };
      if (!res.ok) {
        setTemplateError(data.error ?? "Failed to save email template.");
        return;
      }
      if (data.template) {
        setTemplates((prev) =>
          prev.map((t) => (t.key === data.template!.key ? data.template! : t)),
        );
        setSubjectDraft(data.template.subjectTemplate);
        setBodyDraft(data.template.bodyTemplate);
      }
      setTemplateFeedback(`Saved custom template for ${selected.label}.`);
    } catch {
      setTemplateError("Network error while saving template.");
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleResetTemplate() {
    if (!canEdit || !selected.isCustomized) return;
    setResettingTemplate(true);
    setTemplateError(null);
    setTemplateFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/email-templates/${selected.key}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as {
        error?: string;
        template?: MergedOrgEmailTemplate;
      };
      if (!res.ok) {
        setTemplateError(data.error ?? "Failed to reset email template.");
        return;
      }
      if (data.template) {
        setTemplates((prev) =>
          prev.map((t) => (t.key === data.template!.key ? data.template! : t)),
        );
        setSubjectDraft(data.template.subjectTemplate);
        setBodyDraft(data.template.bodyTemplate);
      }
      setPreview(null);
      setTemplateFeedback(`Reset ${selected.label} back to system default.`);
    } catch {
      setTemplateError("Network error while resetting template.");
    } finally {
      setResettingTemplate(false);
    }
  }

  async function handlePreview() {
    setLoadingPreview(true);
    setPreviewError(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/email-templates/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateKey: selected.key,
          subjectTemplate: subjectDraft,
          bodyTemplate: bodyDraft,
        }),
      });
      const data = (await res.json()) as Partial<PreviewResult> & {
        error?: string;
      };
      if (!res.ok) {
        setPreviewError(data.error ?? "Failed to render preview.");
        return;
      }
      if (data.subject && data.html && data.text) {
        setPreview({
          subject: data.subject,
          html: data.html,
          text: data.text,
        });
      }
    } catch {
      setPreviewError("Network error while rendering preview.");
    } finally {
      setLoadingPreview(false);
    }
  }

  const missingContactEmail = !settings?.contactEmail.trim();

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
          Emails &amp; Automation
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--brand-ink)] sm:text-3xl">
          Email Templates &amp; Follow-Ups
        </h1>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          Manage volunteer email copy and automated follow-ups for{" "}
          <strong>{orgName}</strong>.
          {role === "platform_admin"
            ? " Read-only view — join this workspace as an admin to edit email settings or templates."
            : role === "organizer"
              ? " Read-only view — contact a workspace admin to make changes."
              : isSuspended
                ? " Workspace is suspended — email settings and templates are read-only."
                : ""}
        </p>
      </section>

      {/* Automation Settings Card */}
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            Automation Settings
          </h2>
          <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
            Both automations default to OFF and respect volunteer unsubscribes
            and global suppression rules.
          </p>
        </div>

        <div className="space-y-4 p-6">
          {!settings ? (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
            >
              Private contact email settings are not configured yet for this
              organization. Ask an admin to save a{" "}
              <strong>contact email</strong> in General
              Settings before enabling automated follow-ups or digests.
            </div>
          ) : (
            <>
              {settings.contactEmailSuppressed ? (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                >
                  <strong>Delivery warning:</strong> Your organization&apos;s
                  contact email ({" "}
                  <code className="font-mono">{settings.contactEmail}</code>) is
                  currently on the global suppression list (hard bounce or spam
                  complaint). Weekly Coordinator Digests will be skipped until
                  an admin updates the contact email in General Settings.
                </div>
              ) : null}

              {missingContactEmail ? (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
                >
                  A non-empty <strong>contact email</strong> is required in
                  General Settings to send Weekly Coordinator Digests.
                </div>
              ) : null}

              {settingsError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
                >
                  {settingsError}
                </div>
              ) : null}
              {settingsFeedback ? (
                <div
                  role="status"
                  className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
                >
                  {settingsFeedback}
                </div>
              ) : null}

              <form onSubmit={handleSaveSettings} className="space-y-4">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={followupsEnabled}
                    onChange={(e) => setFollowupsEnabled(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-[var(--brand-primary)] disabled:opacity-60"
                  />
                  <span>
                    <span className="block text-sm font-bold text-[var(--brand-ink)]">
                      Post-Shift Follow-Ups
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--brand-muted)]">
                      Sends thank-you emails to attended volunteers and
                      re-engagement emails to no-shows 1–72 hours after a shift
                      ends (at most once per volunteer per event day; enabling
                      may send for shifts ended within the last 72 hours).
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={digestEnabled}
                    onChange={(e) => setDigestEnabled(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-[var(--brand-primary)] disabled:opacity-60"
                  />
                  <span>
                    <span className="block text-sm font-bold text-[var(--brand-ink)]">
                      Weekly Coordinator Digest
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--brand-muted)]">
                      Sends every Monday at 8:00 AM ({formatTimezoneLabel(orgTimezone)}) to{" "}
                      <code className="font-mono">
                        {settings.contactEmail || "your workspace contact email"}
                      </code>{" "}
                      and stops 7 days after Election Day (enabling mid-week
                      sends this week&apos;s digest on the next scheduled run).
                    </span>
                  </span>
                </label>

                {canEdit ? (
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    {savingSettings ? "Saving..." : "Save Automation Settings"}
                  </button>
                ) : null}
              </form>
            </>
          )}
        </div>
      </section>

      {/* Email Templates Workspace */}
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            Engagement Email Templates
          </h2>
          <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
            Plain-text paragraphs with strict variable allowlists and automatic
            HTML escaping.
          </p>
        </div>

        <div className="grid grid-cols-1 divide-y divide-[var(--brand-border)] lg:grid-cols-[280px_1fr] lg:divide-x lg:divide-y-0">
          {/* Left Pane: 5 Templates */}
          <aside className="space-y-2 p-4">
            {templates.map((tpl) => {
              const active = tpl.key === selected.key;
              return (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => selectTemplate(tpl.key)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? "border-[var(--brand-primary)] bg-[var(--brand-surface)]"
                      : "border-[var(--brand-border)] bg-[var(--brand-canvas)] hover:bg-[var(--brand-surface)]/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--brand-ink)]">
                      {tpl.label}
                    </span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        tpl.isCustomized
                          ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                          : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)]"
                      }`}
                    >
                      {tpl.isCustomized ? "Customized" : "Default"}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--brand-muted)]">
                    {tpl.category}
                  </p>
                </button>
              );
            })}

            <div className="mt-4 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-[11px] leading-relaxed text-[var(--brand-muted)]">
              RSVP confirmation resends,
              shift changes, and cancelation notices always use standard system
              copy so logistics stay reliable.
            </div>
          </aside>

          {/* Right Pane: Editor & Sandboxed Preview */}
          <div className="space-y-5 p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-[var(--brand-ink)]">
                  {selected.label}
                </h3>
                <p className="text-xs text-[var(--brand-muted)]">
                  {selected.category}
                </p>
              </div>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                  selected.isCustomized
                    ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                    : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                }`}
              >
                {selected.isCustomized ? "Customized" : "Default"}
              </span>
            </div>

            {templateError ? (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
              >
                {templateError}
              </div>
            ) : null}
            {templateFeedback ? (
              <div
                role="status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              >
                {templateFeedback}
              </div>
            ) : null}

            <form onSubmit={handleSaveTemplate} className="space-y-4">
              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="tpl-subject"
                    className="text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Subject *
                  </label>
                  <span className="font-mono text-[11px] text-[var(--brand-muted)]">
                    {subjectDraft.length} / 160
                  </span>
                </div>
                <input
                  id="tpl-subject"
                  type="text"
                  maxLength={160}
                  required
                  disabled={!canEdit}
                  value={subjectDraft}
                  onFocus={() => setActiveField("subject")}
                  onChange={(e) => setSubjectDraft(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm disabled:opacity-60"
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="tpl-body"
                    className="text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Body (plain text, blank line creates a paragraph) *
                  </label>
                  <span className="font-mono text-[11px] text-[var(--brand-muted)]">
                    {bodyDraft.length} / 4000
                  </span>
                </div>
                <textarea
                  id="tpl-body"
                  rows={7}
                  maxLength={4000}
                  required
                  disabled={!canEdit}
                  value={bodyDraft}
                  onFocus={() => setActiveField("body")}
                  onChange={(e) => setBodyDraft(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 py-2.5 text-sm leading-relaxed disabled:opacity-60"
                />
              </div>

              <div>
                <p className="text-xs font-semibold text-[var(--brand-ink)]">
                  Insert Variable{" "}
                  <span className="font-normal text-[var(--brand-muted)]">
                    (inserts into {activeField})
                  </span>
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {selected.allowedTokens.map((token) => (
                    <button
                      key={token}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => insertVariable(token)}
                      className="rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3 py-1 font-mono text-xs font-semibold text-[var(--brand-primary)] hover:border-[var(--brand-primary)] disabled:opacity-50"
                    >
                      {`{{${token}}}`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  Non-Removable System Blocks
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-[var(--brand-ink)]">
                  {selected.systemBlocks.map((block) => (
                    <li key={block}>{block}</li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {canEdit ? (
                  <>
                    <button
                      type="submit"
                      disabled={savingTemplate}
                      className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                    >
                      {savingTemplate ? "Saving..." : "Save Template"}
                    </button>
                    <InlineConfirmButton
                      label="Reset Template"
                      confirmLabel="Reset template — your custom copy is deleted"
                      abortLabel="Keep Custom Copy"
                      busyLabel="Resetting..."
                      variant="warning"
                      size="md"
                      busy={resettingTemplate}
                      disabled={!selected.isCustomized}
                      onConfirm={() => handleResetTemplate()}
                    />
                  </>
                ) : null}

                <button
                  type="button"
                  disabled={loadingPreview}
                  onClick={() => void handlePreview()}
                  className="min-h-[44px] rounded-xl border border-[var(--brand-accent)]/40 bg-emerald-50 px-5 text-sm font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                >
                  {loadingPreview ? "Rendering..." : "Preview Email"}
                </button>
              </div>
            </form>

            {previewError ? (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
              >
                {previewError}
              </div>
            ) : null}

            {preview ? (
              <div className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">
                      Preview Subject
                    </p>
                    <p className="truncate text-sm font-bold text-[var(--brand-ink)]">
                      {preview.subject}
                    </p>
                  </div>
                  <div className="flex rounded-lg border border-[var(--brand-border)] bg-white p-0.5 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setPreviewMode("html")}
                      className={`rounded-md px-3 py-1.5 ${
                        previewMode === "html"
                          ? "bg-[var(--brand-primary)] text-white"
                          : "text-[var(--brand-muted)]"
                      }`}
                    >
                      HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode("text")}
                      className={`rounded-md px-3 py-1.5 ${
                        previewMode === "text"
                          ? "bg-[var(--brand-primary)] text-white"
                          : "text-[var(--brand-muted)]"
                      }`}
                    >
                      Plain Text
                    </button>
                  </div>
                </div>

                {previewMode === "html" ? (
                  <iframe
                    title="Email preview"
                    srcDoc={preview.html}
                    sandbox=""
                    className="h-[420px] w-full rounded-lg border border-[var(--brand-border)] bg-white"
                  />
                ) : (
                  <pre className="max-h-[420px] overflow-auto rounded-lg border border-[var(--brand-border)] bg-white p-4 font-mono text-xs whitespace-pre-wrap text-[var(--brand-ink)]">
                    {preview.text}
                  </pre>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
