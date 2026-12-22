"use client";

import { useMemo, useState } from "react";

export interface OrgPersonItem {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  reminders_opt_out: boolean;
  created_at: string;
  active_rsvp_count: number;
  attended_count: number;
}

interface OrgPeopleManagerProps {
  orgSlug: string;
  isSuspended: boolean;
  initialPeople: OrgPersonItem[];
}

export function OrgPeopleManager({
  orgSlug,
  isSuspended,
  initialPeople,
}: OrgPeopleManagerProps) {
  const [people, setPeople] = useState<OrgPersonItem[]>(initialPeople);
  const [search, setSearch] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) {
      return people;
    }
    return people.filter((p) => {
      const name = `${p.first_name} ${p.last_name}`.toLowerCase();
      return (
        name.includes(q) ||
        p.email.toLowerCase().includes(q) ||
        (p.phone ?? "").toLowerCase().includes(q)
      );
    });
  }, [people, search]);

  async function handleDelete(personId: string) {
    if (isSuspended) {
      return;
    }
    setBusyId(personId);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${personId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete person.");
        return;
      }
      setPeople((prev) => prev.filter((p) => p.id !== personId));
      setConfirmDeleteId(null);
      setFeedback("Person deleted and audit log recorded.");
    } catch {
      setError("Network error while deleting person.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div>
          <p className="text-xs font-bold tracking-widest text-[var(--brand-accent)] uppercase">
            Admin Directory
          </p>
          <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
            People ({people.length})
          </h1>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Volunteer records in this organization.
            {isSuspended
              ? " Org is suspended: exports remain enabled, deletions are disabled."
              : ""}
          </p>
        </div>
        <a
          href={`/api/orgs/${orgSlug}/people/export.csv`}
          className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
        >
          Export Full People + RSVPs CSV
        </a>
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

      <div className="relative">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search people by name, email, or phone..."
          aria-label="Search people"
          className="min-h-[48px] w-full rounded-xl border border-[var(--brand-border)] bg-white pr-10 pl-4 text-base text-[var(--brand-ink)] shadow-sm focus:border-[var(--brand-primary)] focus:outline-none"
        />
        {search ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearch("")}
            className="absolute top-1/2 right-3 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-sm font-bold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
          >
            ×
          </button>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
        <table className="min-w-full divide-y divide-[var(--brand-border)] text-left text-sm">
          <thead className="bg-[var(--brand-surface)] text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            <tr>
              <th className="px-5 py-3.5">Name</th>
              <th className="px-5 py-3.5">Contact</th>
              <th className="px-5 py-3.5">Reminders</th>
              <th className="px-5 py-3.5">RSVPs</th>
              <th className="px-5 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--brand-border)]">
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-5 py-12 text-center text-sm text-[var(--brand-muted)]"
                >
                  {people.length === 0
                    ? "No volunteer records yet. People appear here once they RSVP or walk in."
                    : "No matching people found."}
                </td>
              </tr>
            ) : (
              filtered.map((person) => (
                <tr key={person.id} className="hover:bg-[var(--brand-canvas)]/60">
                  <td className="px-5 py-4 font-semibold text-[var(--brand-ink)]">
                    {person.first_name} {person.last_name}
                  </td>
                  <td className="px-5 py-4 text-[var(--brand-muted)]">
                    <div>{person.email}</div>
                    {person.phone ? (
                      <div className="mt-0.5 font-mono text-xs">
                        {person.phone}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-5 py-4">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        person.reminders_opt_out
                          ? "border-amber-300 bg-amber-50 text-amber-950"
                          : "border-emerald-200 bg-emerald-50 text-emerald-900"
                      }`}
                    >
                      {person.reminders_opt_out ? "Opted out" : "Subscribed"}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-[var(--brand-muted)]">
                    {person.active_rsvp_count} active · {person.attended_count}{" "}
                    attended
                  </td>
                  <td className="px-5 py-4 text-right">
                    {confirmDeleteId === person.id ? (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isSuspended || busyId === person.id}
                          onClick={() => handleDelete(person.id)}
                          className="min-h-[34px] rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                        >
                          {busyId === person.id
                            ? "Deleting..."
                            : "Confirm Delete"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[34px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-ink)]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isSuspended}
                        onClick={() => setConfirmDeleteId(person.id)}
                        className="min-h-[34px] rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
