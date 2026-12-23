"use client";

import { useState, type FormEvent } from "react";
import { COMMON_TIMEZONES, formatTimezoneLabel } from "@/lib/ui/format";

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

  const validHex = /^#[0-9A-Fa-f]{6}$/.test(brandColor.trim());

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
      setFeedback("Workspace settings saved.");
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
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          Workspace Name
        </label>
        <input
          required
          disabled={isSuspended}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>
      <div>
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          Brand Color (hex)
        </label>
        <div className="mt-1 flex items-center gap-2">
          <span
            className="h-[44px] w-[44px] shrink-0 rounded-xl border border-[var(--brand-border)] shadow-inner"
            style={{ backgroundColor: validHex ? brandColor : "#5B3E8C" }}
            aria-hidden="true"
          />
          <input
            required
            disabled={isSuspended}
            value={brandColor}
            onChange={(e) => setBrandColor(e.target.value)}
            placeholder="#5B3E8C"
            className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 font-mono text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
          />
        </div>
      </div>
      <div>
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          Time Zone
        </label>
        <select
          required
          disabled={isSuspended}
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        >
          {!COMMON_TIMEZONES.some((tz) => tz.value === timezone) ? (
            <option value={timezone}>{formatTimezoneLabel(timezone)}</option>
          ) : null}
          {COMMON_TIMEZONES.map((tz) => (
            <option key={tz.value} value={tz.value}>
              {tz.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          Contact Email
        </label>
        <input
          type="email"
          required
          disabled={isSuspended}
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>
      <div>
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          Logo URL (https://)
        </label>
        <input
          type="url"
          disabled={isSuspended}
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          placeholder="https://example.org/logo.png"
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>
      <div>
        <label className="block text-xs font-semibold text-[var(--brand-ink)]">
          External Donate URL (https://)
        </label>
        <input
          type="url"
          disabled={isSuspended}
          value={donateUrl}
          onChange={(e) => setDonateUrl(e.target.value)}
          placeholder="https://secure.example.org/donate"
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 sm:col-span-2"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 sm:col-span-2"
        >
          {feedback}
        </p>
      ) : null}

      <div className="pt-1 sm:col-span-2">
        <button
          type="submit"
          disabled={isSuspended || saving}
          className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save Settings"}
        </button>
      </div>
    </form>
  );
}
