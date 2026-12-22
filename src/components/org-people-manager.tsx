"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

export interface SupporterSummaryStats {
  total_supporters: number;
  volunteers: number;
  attended_volunteers: number;
  yard_sign_hosts: number;
  house_party_hosts: number;
  endorsements: number;
  pledged_donors: number | null;
  portal_activated: number;
  lapsed_count: number;
  lapsed_days: number;
}

export interface SupporterDirectoryRow {
  person_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  reminders_opt_out: boolean;
  created_at: string;
  updated_at: string;
  has_portal_account: boolean;
  attended_rsvp_count: number;
  upcoming_rsvp_count: number;
  activity_count: number;
  activity_types: string[];
  last_contacted_on: string | null;
  last_engaged_on: string;
  is_lapsed: boolean;
}

export interface SupporterPagination {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
}

interface OrgPeopleManagerProps {
  orgSlug: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canExportCsv: boolean;
  canAccessFinancials: boolean;
  needsFinancialMfaStepUp: boolean;
  mfaStepUpHref: string;
  initialSummary: SupporterSummaryStats;
  initialPeople: SupporterDirectoryRow[];
  initialPagination: SupporterPagination;
}

const ACTIVITY_LABELS: Record<string, string> = {
  yard_sign: "Yard Sign",
  house_party: "House Party",
  donation_pledge: "Pledge",
  endorsement: "Endorsement",
  outreach_touch: "Outreach",
  custom: "Activity",
};

type FilterKey =
  | "all"
  | "volunteer"
  | "attended"
  | "yard_sign"
  | "house_party"
  | "endorsement"
  | "donation_pledge"
  | "portal"
  | "lapsed";

export function OrgPeopleManager({
  orgSlug,
  isSuspended,
  isReadOnlyPlatformAdmin,
  canWrite,
  canDelete,
  canExportCsv,
  canAccessFinancials,
  needsFinancialMfaStepUp,
  mfaStepUpHref,
  initialSummary,
  initialPeople,
  initialPagination,
}: OrgPeopleManagerProps) {
  const [summary, setSummary] = useState<SupporterSummaryStats>(initialSummary);
  const [people, setPeople] = useState<SupporterDirectoryRow[]>(initialPeople);
  const [pagination, setPagination] =
    useState<SupporterPagination>(initialPagination);

  const [activeFilter, setActiveFilter] = useState<FilterKey>("all");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [loading, setLoading] = useState(false);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function fetchDirectory(params: {
    filter: FilterKey;
    search: string;
    page: number;
  }) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        type: params.filter,
        lapsed_days: String(summary.lapsed_days || 30),
        page: String(params.page),
        page_size: String(pagination.page_size || 25),
      });
      if (params.search.trim()) {
        qs.set("search", params.search.trim());
      }
      const res = await fetch(`/api/orgs/${orgSlug}/people?${qs.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as {
        error?: string;
        summary?: SupporterSummaryStats;
        people?: SupporterDirectoryRow[];
        pagination?: SupporterPagination;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to load supporters.");
        return;
      }
      if (data.summary) setSummary(data.summary);
      if (data.people) setPeople(data.people);
      if (data.pagination) setPagination(data.pagination);
    } catch {
      setError("Network error while loading supporters.");
    } finally {
      setLoading(false);
    }
  }

  function handleFilterChange(next: FilterKey) {
    setActiveFilter(next);
    void fetchDirectory({ filter: next, search: appliedSearch, page: 1 });
  }

  function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = searchInput.trim();
    setAppliedSearch(trimmed);
    void fetchDirectory({ filter: activeFilter, search: trimmed, page: 1 });
  }

  function handleClearSearch() {
    setSearchInput("");
    setAppliedSearch("");
    void fetchDirectory({ filter: activeFilter, search: "", page: 1 });
  }

  async function handleCreateSupporter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setAddBusy(true);
    setAddError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: newFirst,
          last_name: newLast,
          email: newEmail,
          phone: newPhone.trim() || null,
          notes: newNotes,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setAddError(data.error ?? "Failed to add supporter.");
        return;
      }
      setNewFirst("");
      setNewLast("");
      setNewEmail("");
      setNewPhone("");
      setNewNotes("");
      setShowAddModal(false);
      setFeedback("Supporter added.");
      await fetchDirectory({
        filter: activeFilter,
        search: appliedSearch,
        page: 1,
      });
    } catch {
      setAddError("Network error while adding supporter.");
    } finally {
      setAddBusy(false);
    }
  }

  async function handleDelete(personId: string) {
    if (!canDelete) return;
    setBusyDeleteId(personId);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${personId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete supporter.");
        return;
      }
      setConfirmDeleteId(null);
      setFeedback("Supporter deleted and audit log recorded.");
      await fetchDirectory({
        filter: activeFilter,
        search: appliedSearch,
        page: pagination.page,
      });
    } catch {
      setError("Network error while deleting supporter.");
    } finally {
      setBusyDeleteId(null);
    }
  }

  const filterPills: Array<{
    key: FilterKey;
    label: string;
    count: number;
    highlight?: boolean;
  }> = [
    { key: "all", label: "All Supporters", count: summary.total_supporters },
    { key: "volunteer", label: "Volunteers", count: summary.volunteers },
    { key: "attended", label: "Attended", count: summary.attended_volunteers },
    { key: "yard_sign", label: "Yard Signs", count: summary.yard_sign_hosts },
    {
      key: "house_party",
      label: "House Parties",
      count: summary.house_party_hosts,
    },
    { key: "endorsement", label: "Endorsements", count: summary.endorsements },
    ...(canAccessFinancials && summary.pledged_donors !== null
      ? [
          {
            key: "donation_pledge" as const,
            label: "Pledged Donors",
            count: summary.pledged_donors,
          },
        ]
      : []),
    {
      key: "portal",
      label: "Portal Activated",
      count: summary.portal_activated,
    },
    {
      key: "lapsed",
      label: `Lapsed (${summary.lapsed_days}d+)`,
      count: summary.lapsed_count,
      highlight: true,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div>
          <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
            Supporter CRM
          </p>
          <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
            People ({summary.total_supporters})
          </h1>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Unified volunteer and supporter directory with activity history and
            follow-up tracking.
            {isReadOnlyPlatformAdmin
              ? " Read-only operator view."
              : isSuspended
                ? " Org is suspended: exports remain enabled, edits and deletions are disabled."
                : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {canWrite ? (
            <button
              type="button"
              onClick={() => {
                setAddError(null);
                setShowAddModal(true);
              }}
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
            >
              + Add Supporter
            </button>
          ) : null}
          {canExportCsv ? (
            <a
              href={`/api/orgs/${orgSlug}/people/export.csv`}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Export Full People + RSVPs CSV
            </a>
          ) : null}
        </div>
      </div>

      {needsFinancialMfaStepUp ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-950">
          <span>
            You have Call Time / Donor access. Verify 2FA to view Pledged Donors
            and financial records.
          </span>
          <Link
            href={mfaStepUpHref}
            className="inline-flex min-h-[36px] items-center rounded-lg bg-amber-900 px-3.5 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Verify 2FA
          </Link>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Supporter filters">
        {filterPills.map((pill) => {
          const active = activeFilter === pill.key;
          const classes = active
            ? pill.highlight
              ? "border-amber-600 bg-amber-600 text-white shadow-sm"
              : "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white shadow-sm"
            : pill.highlight
              ? "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
              : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]";
          return (
            <button
              key={pill.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleFilterChange(pill.key)}
              className={`inline-flex min-h-[38px] items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${classes}`}
            >
              <span>{pill.label}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  active
                    ? "bg-white/20 text-white"
                    : pill.highlight
                      ? "bg-amber-200/80 text-amber-950"
                      : "bg-[var(--brand-surface)] text-[var(--brand-primary)]"
                }`}
              >
                {pill.count}
              </span>
            </button>
          );
        })}
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}
      {feedback ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          {feedback}
        </div>
      ) : null}

      <form
        onSubmit={handleSearchSubmit}
        className="flex flex-wrap items-center gap-2.5"
      >
        <input
          type="search"
          aria-label="Search supporters"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by name, email, or phone..."
          className="min-h-[44px] min-w-[240px] flex-1 rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading}
          className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          Search
        </button>
        {appliedSearch ? (
          <button
            type="button"
            onClick={handleClearSearch}
            className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Clear
          </button>
        ) : null}
      </form>

      {loading ? (
        <p className="text-sm text-[var(--brand-muted)]">Loading supporters...</p>
      ) : people.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center">
          <p className="text-sm font-medium text-[var(--brand-ink)]">
            No supporters match your current filter.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--brand-border)] overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          {people.map((person) => (
            <li
              key={person.person_id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--brand-canvas)]/50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/app/${orgSlug}/people/${person.person_id}`}
                    className="truncate text-sm font-bold text-[var(--brand-primary)] hover:underline"
                  >
                    {person.first_name} {person.last_name}
                  </Link>
                  {person.has_portal_account ? (
                    <span className="inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-900 uppercase">
                      Portal Activated
                    </span>
                  ) : null}
                  {person.is_lapsed ? (
                    <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950 uppercase">
                      Needs Follow-Up
                    </span>
                  ) : null}
                  {person.reminders_opt_out ? (
                    <span className="inline-flex rounded-full border border-neutral-300 bg-neutral-100 px-2 py-0.5 text-[10px] font-bold text-neutral-700 uppercase">
                      No reminder emails
                    </span>
                  ) : null}
                </div>

                <p className="mt-0.5 truncate text-xs text-[var(--brand-muted)]">
                  {person.email}
                  {person.phone ? ` · ${person.phone}` : ""}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--brand-muted)]">
                  <span className="rounded-md bg-[var(--brand-canvas)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">
                    Attended: {person.attended_rsvp_count}
                  </span>
                  <span className="rounded-md bg-[var(--brand-canvas)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">
                    Upcoming: {person.upcoming_rsvp_count}
                  </span>
                  <span>·</span>
                  <span>Last engaged: {person.last_engaged_on}</span>
                  {person.last_contacted_on ? (
                    <>
                      <span>·</span>
                      <span>Last contacted: {person.last_contacted_on}</span>
                    </>
                  ) : null}
                  {person.activity_types.map((type) => (
                    <span
                      key={type}
                      className="rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-primary)]"
                    >
                      {ACTIVITY_LABELS[type] ?? type}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Link
                  href={`/app/${orgSlug}/people/${person.person_id}`}
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  View Profile
                </Link>
                {canDelete ? (
                  confirmDeleteId === person.person_id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyDeleteId === person.person_id}
                        onClick={() => handleDelete(person.person_id)}
                        className="min-h-[36px] rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                      >
                        {busyDeleteId === person.person_id
                          ? "Deleting..."
                          : "Confirm"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-3 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(person.person_id)}
                      className="min-h-[36px] rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-800 hover:bg-red-100"
                    >
                      Delete
                    </button>
                  )
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {pagination.total_pages > 1 ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--brand-border)] bg-white px-4 py-3 text-xs text-[var(--brand-muted)]">
          <span>
            Page {pagination.page} of {pagination.total_pages} (
            {pagination.total_count} total)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || pagination.page <= 1}
              onClick={() =>
                void fetchDirectory({
                  filter: activeFilter,
                  search: appliedSearch,
                  page: pagination.page - 1,
                })
              }
              className="min-h-[34px] rounded-lg border border-[var(--brand-border)] px-3 font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={loading || pagination.page >= pagination.total_pages}
              onClick={() =>
                void fetchDirectory({
                  filter: activeFilter,
                  search: appliedSearch,
                  page: pagination.page + 1,
                })
              }
              className="min-h-[34px] rounded-lg border border-[var(--brand-border)] px-3 font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      ) : null}

      {showAddModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-supporter-heading"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="add-supporter-heading"
                className="text-lg font-bold text-[var(--brand-ink)]"
              >
                Add Supporter
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg px-2 py-1 text-sm text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleCreateSupporter} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    First Name
                  </label>
                  <input
                    required
                    value={newFirst}
                    onChange={(e) => setNewFirst(e.target.value)}
                    className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Last Name
                  </label>
                  <input
                    required
                    value={newLast}
                    onChange={(e) => setNewLast(e.target.value)}
                    className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Phone (E.164 optional)
                </label>
                <input
                  placeholder="+12025550123"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border)] px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Internal Staff Notes
                </label>
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--brand-border)] px-3 py-2 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>

              {addError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
                >
                  {addError}
                </p>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="min-h-[40px] rounded-xl border border-[var(--brand-border)] px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addBusy}
                  className="min-h-[40px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                >
                  {addBusy ? "Saving..." : "Add Supporter"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
