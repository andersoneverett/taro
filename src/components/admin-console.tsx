"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { TaroLogo } from "@/components/brand";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import {
  COMMON_TIMEZONES,
  formatOrgStatusLabel,
  formatTimezoneLabel,
  pluralize,
} from "@/lib/ui/format";

export interface AdminOrgMemberSummary {
  user_id: string;
  email: string;
  is_banned: boolean;
  is_deleted: boolean;
  verified_totp_count: number;
}

export interface AdminOrgItem {
  id: string;
  name: string;
  slug: string;
  brand_color: string;
  timezone: string;
  status: "active" | "suspended";
  is_demo: boolean;
  contact_email: string;
  admins: AdminOrgMemberSummary[];
}

interface AdminConsoleProps {
  initialOrgs: AdminOrgItem[];
  operatorEmail: string;
}

export function AdminConsole({ initialOrgs, operatorEmail }: AdminConsoleProps) {
  const router = useRouter();
  const [orgs, setOrgs] = useState<AdminOrgItem[]>(initialOrgs);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [orgSearch, setOrgSearch] = useState("");
  const [visibleOrgsCount, setVisibleOrgsCount] = useState(20);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [brandColor, setBrandColor] = useState("#5B3E8C");
  const [timezone, setTimezone] = useState("America/New_York");
  const [contactEmail, setContactEmail] = useState("");
  const [firstAdminEmail, setFirstAdminEmail] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<AdminOrgItem | null>(null);
  const [confirmSlug, setConfirmSlug] = useState("");

  async function refreshOrgs() {
    const res = await fetch("/api/admin/orgs", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { orgs: AdminOrgItem[] };
      setOrgs(data.orgs);
    }
  }

  async function handleCreateOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setBusyId("create");

    try {
      const res = await fetch("/api/admin/orgs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          slug,
          brand_color: brandColor,
          timezone,
          contact_email: contactEmail,
          first_admin_email: firstAdminEmail,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to create organization.");
        return;
      }
      setName("");
      setSlug("");
      setContactEmail("");
      setFirstAdminEmail("");
      setShowCreateForm(false);
      setFeedback("Organization created and first admin invited.");
      await refreshOrgs();
    } catch {
      setError("Network error while creating organization.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleStatus(org: AdminOrgItem) {
    const nextStatus = org.status === "active" ? "suspended" : "active";
    setError(null);
    setFeedback(null);
    setBusyId(`status:${org.id}`);

    try {
      const res = await fetch(`/api/admin/orgs/${org.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update organization status.");
        return;
      }
      setFeedback(
        `Organization "${org.slug}" is now ${nextStatus}.`,
      );
      await refreshOrgs();
    } catch {
      setError("Network error while updating organization status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleResetMfa(org: AdminOrgItem, userId: string) {
    setError(null);
    setFeedback(null);
    setBusyId(`mfa:${org.id}:${userId}`);

    try {
      const res = await fetch(
        `/api/admin/orgs/${org.id}/admins/${userId}/reset-mfa`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        error?: string;
        removedFactorCount?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to reset admin MFA.");
        return;
      }
      const removedCount = data.removedFactorCount ?? 0;
      setFeedback(
        `Two-factor authentication reset (${removedCount} authenticator ${pluralize(removedCount, "app")} removed) and logged.`,
      );
      await refreshOrgs();
    } catch {
      setError("Network error while resetting two-factor authentication.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deleteTarget) {
      return;
    }
    setError(null);
    setFeedback(null);
    setBusyId(`delete:${deleteTarget.id}`);

    try {
      const res = await fetch(`/api/admin/orgs/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm_slug: confirmSlug }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete organization.");
        return;
      }
      setFeedback(
        `Organization "${deleteTarget.slug}" deleted and logged.`,
      );
      setDeleteTarget(null);
      setConfirmSlug("");
      await refreshOrgs();
    } catch {
      setError("Network error while deleting organization.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="space-y-8">
      <header className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
        <div className="flex flex-wrap items-center justify-between gap-4 p-6">
          <div>
            <div className="mb-2 flex items-center gap-2.5">
              <TaroLogo variant="horizontal" height={28} />
              <span className="h-4 w-px bg-[var(--brand-border)]" aria-hidden="true" />
              <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
                Platform Operator Console
              </p>
            </div>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-[var(--brand-ink)]">
              Organizations
            </h1>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              Signed in as <span className="font-medium text-[var(--brand-ink)]">{operatorEmail}</span>{" "}
              <span className="ml-1 inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                Authenticator app (2FA) verified
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[40px] rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Sign out
          </button>
        </div>
      </header>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
        <div className="min-w-[220px] flex-1 sm:max-w-sm">
          <label htmlFor="admin-org-search" className="sr-only">
            Search organizations
          </label>
          <input
            id="admin-org-search"
            type="search"
            value={orgSearch}
            onChange={(e) => {
              setOrgSearch(e.target.value);
              setVisibleOrgsCount(20);
            }}
            placeholder="Search organizations by name, slug, or email..."
            className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowCreateForm((prev) => !prev)}
          className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
        >
          {showCreateForm ? "Close Form" : "+ New Organization"}
        </button>
      </div>

      {showCreateForm ? (
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
          Create Organization
        </h2>
        <form
          onSubmit={handleCreateOrg}
          className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          <div>
            <label className="block text-sm font-medium text-[var(--brand-ink)]">
              Name
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Maple Valley Neighbors"
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[var(--brand-ink)]">
              Slug
            </label>
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="maple-valley"
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Brand Color (hex)
            </label>
            <div className="mt-1 flex items-center gap-2">
              <span
                className="h-[38px] w-[38px] shrink-0 rounded-lg border border-[var(--brand-border)]"
                style={{
                  backgroundColor: /^#[0-9A-Fa-f]{6}$/.test(brandColor.trim())
                    ? brandColor
                    : "#5B3E8C",
                }}
                aria-hidden="true"
              />
              <input
                required
                value={brandColor}
                onChange={(e) => setBrandColor(e.target.value)}
                placeholder="#5B3E8C"
                className="w-full rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2 font-mono text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-[var(--brand-ink)]">
              Time Zone
            </label>
            <select
              required
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-[var(--brand-ink)]">
              Contact Email
            </label>
            <input
              type="email"
              required
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="contact@campaign.org"
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[var(--brand-ink)]">
              First Admin Email
            </label>
            <input
              type="email"
              required
              value={firstAdminEmail}
              onChange={(e) => setFirstAdminEmail(e.target.value)}
              placeholder="lead@campaign.org"
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={busyId === "create"}
              className="rounded-lg bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
            >
              {busyId === "create"
                ? "Creating..."
                : "Create Org & Invite Admin"}
            </button>
          </div>
        </form>
      </section>
      ) : null}

      {(() => {
        const q = orgSearch.trim().toLowerCase();
        const filteredOrgs = q
          ? orgs.filter(
              (o) =>
                o.name.toLowerCase().includes(q) ||
                o.slug.toLowerCase().includes(q) ||
                o.contact_email.toLowerCase().includes(q),
            )
          : orgs;
        const displayedOrgs = filteredOrgs.slice(0, visibleOrgsCount);
        return (
      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-[var(--brand-ink)]">
          All Organizations ({filteredOrgs.length})
        </h2>
        {displayedOrgs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center text-sm text-[var(--brand-muted)]">
            {q
              ? "No organizations match your search."
              : "No organizations provisioned yet. Click “+ New Organization” to create one."}
          </div>
        ) : null}
        {displayedOrgs.map((org) => (
          <article
            key={org.id}
            className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <span
                    className="inline-block h-3.5 w-3.5 rounded-full border border-black/10"
                    style={{ backgroundColor: org.brand_color }}
                    aria-hidden="true"
                  />
                  <h3 className="text-lg font-semibold text-[var(--brand-ink)]">
                    {org.name}
                  </h3>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      org.status === "active"
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-amber-100 text-amber-900"
                    }`}
                  >
                    {formatOrgStatusLabel(org.status)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-[var(--brand-muted)]">
                  Slug: <code className="font-mono">{org.slug}</code> ·{" "}
                  {formatTimezoneLabel(org.timezone)} · Contact: {org.contact_email || "—"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {org.status === "active" ? (
                  <InlineConfirmButton
                    label="Suspend Org"
                    confirmLabel="Suspend org — disables edits and public RSVPs"
                    abortLabel="Keep Active"
                    busyLabel="Suspending..."
                    variant="warning"
                    busy={busyId === `status:${org.id}`}
                    onConfirm={() => handleToggleStatus(org)}
                  />
                ) : (
                  <button
                    type="button"
                    disabled={busyId === `status:${org.id}`}
                    onClick={() => handleToggleStatus(org)}
                    className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-border)]/50 disabled:opacity-60"
                  >
                    Reactivate Org
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDeleteTarget(org);
                    setConfirmSlug("");
                  }}
                  className="min-h-[36px] rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
                >
                  Delete Org
                </button>
              </div>
            </div>

            <div className="mt-4 border-t border-[var(--brand-border)]/70 pt-4">
              <p className="text-xs font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
                Org Admins
              </p>
              {org.admins.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--brand-muted)]">
                  No admins assigned.
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-[var(--brand-border)]/50">
                  {org.admins.map((adm) => (
                    <li
                      key={adm.user_id}
                      className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"
                    >
                      <div>
                        <span className="font-medium text-[var(--brand-ink)]">
                          {adm.email}
                        </span>
                        <span className="ml-2 text-xs text-[var(--brand-muted)]">
                          Authenticator apps: {adm.verified_totp_count}
                          {adm.is_banned ? " · banned" : ""}
                          {adm.is_deleted ? " · deleted" : ""}
                        </span>
                      </div>
                      <InlineConfirmButton
                        label="Reset 2FA"
                        confirmLabel="Reset MFA — removes their authenticator"
                        abortLabel="Keep 2FA"
                        busyLabel="Resetting..."
                        variant="warning"
                        busy={busyId === `mfa:${org.id}:${adm.user_id}`}
                        onConfirm={() => handleResetMfa(org, adm.user_id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </article>
        ))}
        {filteredOrgs.length > visibleOrgsCount ? (
          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={() => setVisibleOrgsCount((prev) => prev + 20)}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Show more organizations ({filteredOrgs.length - visibleOrgsCount} remaining)
            </button>
          </div>
        ) : null}
      </section>
        );
      })()}

      {deleteTarget ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <form
            onSubmit={handleDeleteOrg}
            className="w-full max-w-md rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-xl"
          >
            <h3 className="text-lg font-bold text-red-900">
              Delete &ldquo;{deleteTarget.name}&rdquo;?
            </h3>
            <p className="mt-2 text-sm text-[var(--brand-muted)]">
              This permanently deletes the organization and its data. Activity
              audit history is preserved for compliance. Type{" "}
              <code className="font-mono font-semibold text-[var(--brand-ink)]">
                {deleteTarget.slug}
              </code>{" "}
              to confirm.
            </p>
            <input
              required
              autoFocus
              value={confirmSlug}
              onChange={(e) => setConfirmSlug(e.target.value)}
              placeholder={deleteTarget.slug}
              className="mt-4 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 font-mono text-sm"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-[var(--brand-border)] px-4 py-2 text-sm font-medium text-[var(--brand-ink)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  confirmSlug !== deleteTarget.slug ||
                  busyId === `delete:${deleteTarget.id}`
                }
                className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                Permanently Delete
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
