"use client";

import { useState, type FormEvent } from "react";

interface OrgSettingsFormProps {
  orgSlug: string;
  isSuspended: boolean;
  initial: {
    name: string;
    brand_color: string;
    timezone: string;
    contact_email: string;
    logo_url: string | null;
    external_donate_url: string | null;
  };
}

export function OrgSettingsForm({
  orgSlug,
  isSuspended,
  initial,
}: OrgSettingsFormProps) {
  const [name, setName] = useState(initial.name);
  const [brandColor, setBrandColor] = useState(initial.brand_color);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [contactEmail, setContactEmail] = useState(initial.contact_email);
  const [logoUrl, setLogoUrl] = useState(initial.logo_url ?? "");
  const [donateUrl, setDonateUrl] = useState(initial.external_donate_url ?? "");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSuspended) {
      return;
    }
    setSaving(true);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          brand_color: brandColor,
          timezone,
          contact_email: contactEmail,
          logo_url: logoUrl || null,
          external_donate_url: donateUrl || null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update settings.");
        return;
      }
      setFeedback("Organization settings saved.");
    } catch {
      setError("Network error while saving settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2"
    >
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          Organization Name
        </label>
        <input
          required
          disabled={isSuspended}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          Brand Color (hex)
        </label>
        <input
          required
          disabled={isSuspended}
          value={brandColor}
          onChange={(e) => setBrandColor(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 font-mono text-sm disabled:bg-gray-100"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          IANA Timezone
        </label>
        <input
          required
          disabled={isSuspended}
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          Contact Email
        </label>
        <input
          type="email"
          required
          disabled={isSuspended}
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          Logo URL (https://)
        </label>
        <input
          type="url"
          disabled={isSuspended}
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          placeholder="https://example.org/logo.png"
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-[var(--brand-ink)]">
          External Donate URL (https://)
        </label>
        <input
          type="url"
          disabled={isSuspended}
          value={donateUrl}
          onChange={(e) => setDonateUrl(e.target.value)}
          placeholder="https://secure.example.org/donate"
          className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm disabled:bg-gray-100"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="sm:col-span-2 rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-3.5 py-2.5 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={isSuspended || saving}
          className="rounded-lg bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save Settings"}
        </button>
      </div>
    </form>
  );
}
