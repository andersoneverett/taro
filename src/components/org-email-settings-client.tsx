"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import { useUnsavedChangesWarning } from "@/hooks/use-unsaved-changes-warning";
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

const TOKEN_DESCRIPTIONS: Record<string, string> = {
  first_name: "Volunteer's first name (e.g., Jordan)",
  org_name: "Your workspace's public display name",
  event_title: "Title of the event",
  location: "Event address or virtual join instructions",
  shift_time: "Formatted shift date and time window",
  events_url: "Link to your workspace's upcoming public events page",
};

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

  const [subjectDraft, setSubjectDraft] = useState(selected.subjectTemplate);
  const [bodyDraft, setBodyDraft] = useState(selected.bodyTemplate);
  const [activeField, setActiveField] = useState<"subject" | "body">("body");
  const [pendingSwitchKey, setPendingSwitchKey] =
    useState<EditableTemplateKey | null>(null);

  const subjectInputRef = useRef<HTMLInputElement>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);

  const [savingTemplate, setSavingTemplate] = useState(false);
  const [resettingTemplate, setResettingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [templateFeedback, setTemplateFeedback] = useState<string | null>(null);

  // Preview & test-send state
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewMode, setPreviewMode] = useState<"html" | "text">("html");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [sendingTest, setSendingTest] = useState(false);
  const [testSendFeedback, setTestSendFeedback] = useState<string | null>(null);
  const [testSendError, setTestSendError] = useState<string | null>(null);

  const isSettingsDirty =
    canEdit &&
    settings !== null &&
    (followupsEnabled !== settings.postShiftFollowupsEnabled ||
      digestEnabled !== settings.weeklyDigestEnabled);

  const isTemplateDirty =
    canEdit &&
    (subjectDraft !== selected.subjectTemplate ||
      bodyDraft !== selected.bodyTemplate);

  useUnsavedChangesWarning(isSettingsDirty || isTemplateDirty);

  const pendingTemplate = pendingSwitchKey
    ? templates.find((t) => t.key === pendingSwitchKey) ?? null
    : null;

  function applyTemplateSelection(key: EditableTemplateKey) {
    const next = templates.find((t) => t.key === key);
    if (!next) return;
    setSelectedKey(key);
    setSubjectDraft(next.subjectTemplate);
    setBodyDraft(next.bodyTemplate);
    setPendingSwitchKey(null);
    setTemplateError(null);
    setTemplateFeedback(null);
    setPreview(null);
    setPreviewError(null);
    setTestSendFeedback(null);
    setTestSendError(null);
  }

  function requestTemplateSwitch(key: EditableTemplateKey) {
    if (key === selectedKey) return;
    if (isTemplateDirty) {
      setPendingSwitchKey(key);
      return;
    }
    applyTemplateSelection(key);
  }

  function discardTemplateEdits() {
    setSubjectDraft(selected.subjectTemplate);
    setBodyDraft(selected.bodyTemplate);
    setPendingSwitchKey(null);
    setTemplateError(null);
    setTemplateFeedback(null);
  }

  function insertVariable(token: string) {
    if (!canEdit) return;
    const snippet = `{{${token}}}`;

    if (activeField === "subject") {
      const el = subjectInputRef.current;
      const start = el?.selectionStart ?? subjectDraft.length;
      const end = el?.selectionEnd ?? subjectDraft.length;
      const next = (
        subjectDraft.slice(0, start) +
        snippet +
        subjectDraft.slice(end)
      ).slice(0, 160);
      setSubjectDraft(next);
      const nextCursor = Math.min(start + snippet.length, next.length);
      requestAnimationFrame(() => {
        if (subjectInputRef.current) {
          subjectInputRef.current.focus();
          subjectInputRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
    } else {
      const el = bodyTextareaRef.current;
      const start = el?.selectionStart ?? bodyDraft.length;
      const end = el?.selectionEnd ?? bodyDraft.length;
      const next = (
        bodyDraft.slice(0, start) +
        snippet +
        bodyDraft.slice(end)
      ).slice(0, 4000);
      setBodyDraft(next);
      const nextCursor = Math.min(start + snippet.length, next.length);
      requestAnimationFrame(() => {
        if (bodyTextareaRef.current) {
          bodyTextareaRef.current.focus();
          bodyTextareaRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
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
      setPendingSwitchKey(null);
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
      setPendingSwitchKey(null);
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

  async function handleSendTestEmail() {
    if (!canEdit) return;
    setSendingTest(true);
    setTestSendError(null);
    setTestSendFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/email-templates/test-send`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            templateKey: selected.key,
            subjectTemplate: subjectDraft,
            bodyTemplate: bodyDraft,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        sentTo?: string;
      };
      if (!res.ok) {
        setTestSendError(data.error ?? "Failed to send test email.");
        return;
      }
      setTestSendFeedback(
        `Test email sent to ${data.sentTo ?? settings?.contactEmail ?? "your workspace contact email"}.`,
      );
    } catch {
      setTestSendError("Network error while sending test email.");
    } finally {
      setSendingTest(false);
    }
  }

  const missingContactEmail = !settings?.contactEmail.trim();
  const canSendTestEmail =
    canEdit && !missingContactEmail && !settings?.contactEmailSuppressed;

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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
          <div>
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Automation Settings
            </h2>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              Both automations start off. Taro automatically skips anyone who
              unsubscribed or whose email address previously bounced or marked
              mail as spam.
            </p>
          </div>
          {isSettingsDirty ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
              Unsaved changes
            </span>
          ) : null}
        </div>

        <div className="space-y-4 p-6">
          {!settings ? (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
            >
              No workspace contact email is saved yet. Ask an admin to add a{" "}
              <strong>contact email</strong> in General Settings before enabling
              automated follow-ups or digests.
            </div>
          ) : (
            <>
              {settings.contactEmailSuppressed ? (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                >
                  <strong>Delivery paused for contact email:</strong>{" "}
                  <code className="font-mono">{settings.contactEmail}</code>{" "}
                  previously bounced or marked an email as spam. Update your
                  contact email in General Settings to resume Weekly Coordinator
                  Digests and test emails.
                </div>
              ) : null}

              {missingContactEmail ? (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
                >
                  Add a <strong>contact email</strong> in General Settings to
                  receive Weekly Coordinator Digests and test emails.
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
                      Automatically emails attended volunteers a thank-you and
                      no-shows a re-engagement invite 1–72 hours after their
                      shift ends (at most once per volunteer per day; turning
                      this on includes shifts that ended in the last 72 hours).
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
                      Sends a Monday 8:00 AM ({formatTimezoneLabel(orgTimezone)})
                      summary to{" "}
                      <code className="font-mono">
                        {settings.contactEmail || "your workspace contact email"}
                      </code>{" "}
                      and stops automatically 7 days after Election Day.
                    </span>
                  </span>
                </label>

                {canEdit ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={savingSettings || !isSettingsDirty}
                      className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                    >
                      {savingSettings ? "Saving..." : "Save Automation Settings"}
                    </button>
                    {!isSettingsDirty ? (
                      <span className="text-xs text-[var(--brand-muted)]">
                        All changes saved
                      </span>
                    ) : null}
                  </div>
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
            Write plain-text paragraphs and insert supported variables. Event
            logistics, calendar invites, and unsubscribe links are added
            automatically.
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
                  onClick={() => requestTemplateSwitch(tpl.key)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? "border-[var(--brand-primary)] bg-[var(--brand-surface)]"
                      : "border-[var(--brand-border)] bg-[var(--brand-canvas)] hover:bg-[var(--brand-surface)]/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--brand-ink)]">
                      {tpl.label}
                      {active && isTemplateDirty ? " •" : ""}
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
              RSVP confirmation resends, shift changes, and cancelation notices
              always use standard system copy so logistics stay reliable.
            </div>
          </aside>

          {/* Right Pane: Editor & Sandboxed Preview */}
          <div className="space-y-5 p-6">
            {pendingTemplate ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
              >
                <span>
                  You have unsaved edits to{" "}
                  <strong>{selected.label}</strong>. Switch to{" "}
                  <strong>{pendingTemplate.label}</strong> and discard them?
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyTemplateSelection(pendingTemplate.key)}
                    className="min-h-[36px] rounded-lg bg-amber-900 px-3.5 text-xs font-semibold text-white hover:bg-amber-800"
                  >
                    Discard &amp; Switch
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingSwitchKey(null)}
                    className="min-h-[36px] rounded-lg border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                  >
                    Keep Editing
                  </button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-[var(--brand-ink)]">
                  {selected.label}
                </h3>
                <p className="text-xs text-[var(--brand-muted)]">
                  {selected.category}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isTemplateDirty ? (
                  <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
                    Unsaved changes
                  </span>
                ) : null}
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
            {testSendError ? (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
              >
                {testSendError}
              </div>
            ) : null}
            {testSendFeedback ? (
              <div
                role="status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              >
                {testSendFeedback}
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
                  ref={subjectInputRef}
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
                  ref={bodyTextareaRef}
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

              <div className="space-y-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <p className="text-xs font-semibold text-[var(--brand-ink)]">
                  Insert Variable at Cursor{" "}
                  <span className="font-normal text-[var(--brand-muted)]">
                    (inserts into {activeField})
                  </span>
                </p>
                <div className="flex flex-wrap gap-2">
                  {selected.allowedTokens.map((token) => (
                    <button
                      key={token}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => insertVariable(token)}
                      title={TOKEN_DESCRIPTIONS[token] ?? token}
                      className="rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3 py-1 font-mono text-xs font-semibold text-[var(--brand-primary)] hover:border-[var(--brand-primary)] disabled:opacity-50"
                    >
                      {`{{${token}}}`}
                    </button>
                  ))}
                </div>
                <dl className="grid gap-1.5 border-t border-[var(--brand-border)] pt-2.5 text-xs sm:grid-cols-2">
                  {selected.allowedTokens.map((token) => (
                    <div key={token} className="flex items-baseline gap-1.5">
                      <dt className="shrink-0 font-mono font-semibold text-[var(--brand-primary)]">
                        {`{{${token}}}`}
                      </dt>
                      <dd className="text-[var(--brand-muted)]">
                        — {TOKEN_DESCRIPTIONS[token] ?? token}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  Automatically Included Blocks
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
                      disabled={savingTemplate || !isTemplateDirty}
                      className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                    >
                      {savingTemplate ? "Saving..." : "Save Template"}
                    </button>
                    {isTemplateDirty ? (
                      <button
                        type="button"
                        disabled={savingTemplate}
                        onClick={discardTemplateEdits}
                        className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                      >
                        Discard Changes
                      </button>
                    ) : null}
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

                {canEdit ? (
                  <button
                    type="button"
                    disabled={sendingTest || !canSendTestEmail}
                    onClick={() => void handleSendTestEmail()}
                    className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                  >
                    {sendingTest ? "Sending Test..." : "Send Test Email"}
                  </button>
                ) : null}
              </div>

              {canEdit ? (
                <p className="text-xs text-[var(--brand-muted)]">
                  {canSendTestEmail
                    ? `Send Test Email delivers a sample copy to ${settings?.contactEmail}.`
                    : missingContactEmail
                      ? "Add a workspace contact email in General Settings to enable Send Test Email."
                      : "Update your blocked contact email in General Settings to enable Send Test Email."}
                </p>
              ) : null}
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
