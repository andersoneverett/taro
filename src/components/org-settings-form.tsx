"use client";

import { useState, type FormEvent } from "react";
import {
  COMMON_TIMEZONES,
  formatTimezoneLabel,
  getContrastInk,
  getContrastRatio,
  hasAccessibleBrandSurfaceContrast,
} from "@/lib/ui/format";

interface OrgSettingsFormProps {
  orgSlug: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin?: boolean;
  initial: {
    name: string;
    brand_color: string;
    timezone: string;
    contact_email: string;
    logo_url: string | null;
    external_donate_url: string | null;
    paid_for_by?: string | null;
    mailing_address?: string | null;
  };
}

export function OrgSettingsForm({
  orgSlug,
  isSuspended,
  isReadOnlyPlatformAdmin = false,
  initial,
}: OrgSettingsFormProps) {
  const isReadOnly = isSuspended || isReadOnlyPlatformAdmin;
  const [name, setName] = useState(initial.name);
  const [brandColor, setBrandColor] = useState(initial.brand_color);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [contactEmail, setContactEmail] = useState(initial.contact_email);
  const [logoUrl, setLogoUrl] = useState(initial.logo_url ?? "");
  const [donateUrl, setDonateUrl] = useState(initial.external_donate_url ?? "");
  const [paidForBy, setPaidForBy] = useState(initial.paid_for_by ?? "");
  const [mailingAddress, setMailingAddress] = useState(
    initial.mailing_address ?? "",
  );
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const normalizedColor = brandColor.trim().toUpperCase();
  const validHex = /^#[0-9A-F]{6}$/.test(normalizedColor);
  const previewColor = validHex ? normalizedColor : "#5B3E8C";
  const previewInk = getContrastInk(previewColor);
  const surfaceContrast = validHex ? getContrastRatio(normalizedColor, "#FFFFFF") : null;
  const meetsContrastFloor = validHex && hasAccessibleBrandSurfaceContrast(normalizedColor);
  const validLogoUrl =
    logoUrl.trim().startsWith("https://") ||
    logoUrl.trim().startsWith("http://127.0.0.1:") ||
    logoUrl.trim().startsWith("http://localhost:")
      ? logoUrl.trim()
      : null;

  async function handleLogoUpload(file: File) {
    if (isReadOnly) return;
    setUploadingLogo(true);
    setError(null);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/settings/logo`,
        {
          method: "POST",
          body: form,
        },
      );
      const data = (await res.json()) as { logo_url?: string; error?: string };
      if (!res.ok || !data.logo_url) {
        setError(data.error ?? "Could not upload logo.");
        return;
      }
      setLogoUrl(data.logo_url);
      setFeedback("Workspace logo uploaded.");
    } catch {
      setError("Network error while uploading logo.");
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleLogoRemove() {
    if (isReadOnly) return;
    setUploadingLogo(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/settings/logo`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not remove logo.");
        return;
      }
      setLogoUrl("");
      setFeedback("Workspace logo removed.");
    } catch {
      setError("Network error while removing logo.");
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReadOnly) {
      return;
    }
    if (validHex && !meetsContrastFloor) {
      setError(
        "Choose a darker brand color so public headers and buttons stay clearly visible against light backgrounds.",
      );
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
          brand_color: normalizedColor,
          timezone,
          contact_email: contactEmail,
          external_donate_url: donateUrl || null,
          paid_for_by: paidForBy.trim() || null,
          mailing_address: mailingAddress.trim() || null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not save workspace settings.");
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
        <label
          htmlFor="settings-name"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          Workspace Name
        </label>
        <input
          id="settings-name"
          required
          disabled={isReadOnly}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>
      <div>
        <label
          htmlFor="settings-brand-color"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          Brand Color
        </label>
        <div className="mt-1 flex items-center gap-2">
          <input
            type="color"
            aria-label="Pick brand color"
            disabled={isReadOnly}
            value={previewColor}
            onChange={(e) => setBrandColor(e.target.value.toUpperCase())}
            className="h-[44px] w-[48px] shrink-0 cursor-pointer rounded-xl border border-[var(--brand-border-strong)] bg-white p-1 disabled:cursor-not-allowed"
          />
          <input
            id="settings-brand-color"
            required
            disabled={isReadOnly}
            value={brandColor}
            onChange={(e) => setBrandColor(e.target.value)}
            placeholder="Example: #5B3E8C"
            className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 font-mono text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
          />
        </div>
        {validHex && !meetsContrastFloor ? (
          <p className="mt-1 text-xs font-semibold text-red-800">
            Too light ({surfaceContrast?.toFixed(1)}:1 vs white). Choose a darker shade (at least 3.0:1).
          </p>
        ) : validHex ? (
          <p className="mt-1 text-xs text-[var(--brand-muted)]">
            Accessible contrast ({surfaceContrast?.toFixed(1)}:1 vs white).
          </p>
        ) : null}
      </div>

      {/* Live public header & button preview */}
      <div className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:col-span-2">
        <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Live Public Page Preview
        </p>
        <div className="mt-3 overflow-hidden rounded-xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div
            className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
            style={{ backgroundColor: previewColor, color: previewInk }}
          >
            <div className="flex items-center gap-3">
              {validLogoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={validLogoUrl}
                  alt=""
                  aria-hidden="true"
                  className="h-9 w-9 shrink-0 rounded-lg border border-black/15 bg-white object-contain p-0.5"
                />
              ) : (
                <span
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-current/25 text-sm font-bold"
                  aria-hidden="true"
                >
                  {(name.trim() || "T").slice(0, 1).toUpperCase()}
                </span>
              )}
              <div>
                <p className="text-sm font-bold leading-tight">
                  {name.trim() || "Your Workspace"}
                </p>
                <p className="text-xs opacity-85">Upcoming volunteer events</p>
              </div>
            </div>
            <span
              className="inline-flex min-h-[36px] items-center rounded-lg px-3.5 text-xs font-semibold shadow-sm"
              style={{
                backgroundColor: previewInk === "#FFFFFF" ? "#FFFFFF" : "#1B1426",
                color: previewInk === "#FFFFFF" ? previewColor : "#FFFFFF",
              }}
            >
              Sign Up for a Shift
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-[var(--brand-muted)]">
            <span>Public RSVP button preview</span>
            <span
              className="inline-flex min-h-[34px] items-center rounded-lg px-3.5 text-xs font-semibold shadow-sm"
              style={{ backgroundColor: previewColor, color: previewInk }}
            >
              Confirm RSVP
            </span>
          </div>
        </div>
      </div>

      <div>
        <label
          htmlFor="settings-timezone"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          Time Zone
        </label>
        <select
          id="settings-timezone"
          required
          disabled={isReadOnly}
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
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
        <label
          htmlFor="settings-contact-email"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          Contact Email
        </label>
        <input
          id="settings-contact-email"
          type="email"
          required
          disabled={isReadOnly}
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>
      <div>
        <label
          htmlFor="settings-logo-file"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          Workspace Logo
        </label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input
            id="settings-logo-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={isReadOnly || uploadingLogo}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleLogoUpload(file);
              }
              e.target.value = "";
            }}
            className="block w-full text-xs text-[var(--brand-muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--brand-border-strong)] file:bg-white file:px-3 file:py-2 file:text-xs file:font-semibold file:text-[var(--brand-ink)] hover:file:bg-[var(--brand-surface)] disabled:opacity-60"
          />
          {logoUrl ? (
            <button
              type="button"
              disabled={isReadOnly || uploadingLogo}
              onClick={handleLogoRemove}
              className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
            >
              {uploadingLogo ? "Updating..." : "Remove logo"}
            </button>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          JPEG, PNG, or WebP. Automatically resized and stripped of metadata.
        </p>
      </div>
      <div>
        <label
          htmlFor="settings-donate-url"
          className="block text-xs font-semibold text-[var(--brand-ink)]"
        >
          External Donate URL (https://)
        </label>
        <input
          id="settings-donate-url"
          type="url"
          disabled={isReadOnly}
          value={donateUrl}
          onChange={(e) => setDonateUrl(e.target.value)}
          placeholder="Example: https://secure.example.org/donate"
          className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
        />
      </div>

      <div className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:col-span-2">
        <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          Broadcast Email Disclosures
        </p>
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          Included in the footer of broadcast email updates alongside the one-click unsubscribe link.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="settings-paid-for-by"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Paid For By Disclosure
            </label>
            <input
              id="settings-paid-for-by"
              maxLength={200}
              disabled={isReadOnly}
              value={paidForBy}
              onChange={(e) => setPaidForBy(e.target.value)}
              placeholder="Example: Paid for by Neighbors for Transit"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="settings-mailing-address"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Mailing Address
            </label>
            <input
              id="settings-mailing-address"
              maxLength={300}
              disabled={isReadOnly}
              value={mailingAddress}
              onChange={(e) => setMailingAddress(e.target.value)}
              placeholder="Example: PO Box 123, Any City, ST 01234"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
            />
          </div>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950 sm:col-span-2"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 sm:col-span-2"
        >
          {feedback}
        </p>
      ) : null}

      {!isReadOnlyPlatformAdmin ? (
        <div className="pt-1 sm:col-span-2">
          <button
            type="submit"
            disabled={isReadOnly || saving || (validHex && !meetsContrastFloor)}
            className="inline-flex min-h-[42px] items-center rounded-lg bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>
      ) : null}
    </form>
  );
}
