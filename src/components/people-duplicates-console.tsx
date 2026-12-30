"use client";

import { useState, type FormEvent } from "react";
import { TaroEmptyState } from "@/components/taro-pizzazz";

export interface DuplicatePersonSummary {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  preferred_language: string | null;
  ward_precinct: string | null;
  preferred_contact_method: string | null;
  source_code: string | null;
  owner_person_id: string | null;
  do_not_contact: boolean;
  do_not_call: boolean;
  reminders_opt_out: boolean;
  broadcast_opt_out: boolean;
  bad_email: boolean;
  bad_phone: boolean;
  has_portal_account: boolean;
  rsvp_count: number;
  attended_count: number;
  activity_count: number;
  call_count: number;
  tags: Array<{ id: string; name: string; slug: string; color: string }>;
  external_ids: Array<{ system: string; external_id: string }>;
  created_at: string;
}

export interface DuplicatePair {
  match_reason: "exact_phone" | "same_name_different_email";
  match_reasons: string[];
  person_a: DuplicatePersonSummary;
  person_b: DuplicatePersonSummary;
}

interface PeopleDuplicatesConsoleProps {
  orgSlug: string;
  canMerge: boolean;
  isSuspended: boolean;
  initialPairs: DuplicatePair[];
}

const SCALAR_OVERRIDE_FIELDS: Array<{
  key:
    | "first_name"
    | "last_name"
    | "email"
    | "phone"
    | "preferred_language"
    | "ward_precinct"
    | "preferred_contact_method"
    | "source_code";
  label: string;
}> = [
  { key: "first_name", label: "First Name" },
  { key: "last_name", label: "Last Name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "preferred_language", label: "Preferred Language" },
  { key: "ward_precinct", label: "Ward / Precinct" },
  { key: "preferred_contact_method", label: "Contact Method" },
  { key: "source_code", label: "Source Code" },
];

export function PeopleDuplicatesConsole({
  orgSlug,
  canMerge,
  isSuspended,
  initialPairs,
}: PeopleDuplicatesConsoleProps) {
  const [pairs, setPairs] = useState<DuplicatePair[]>(initialPairs);
  const [activePair, setActivePair] = useState<{
    primary: DuplicatePersonSummary;
    secondary: DuplicatePersonSummary;
  } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, "primary" | "secondary">>({});
  const [extOverrides, setExtOverrides] = useState<Record<string, "primary" | "secondary">>({});
  const [confirmed, setConfirmed] = useState(false);
  const [merging, setMerging] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manual merge by name/email search OR Person ID fallback
  const [manualPrimaryId, setManualPrimaryId] = useState("");
  const [manualSecondaryId, setManualSecondaryId] = useState("");
  const [manualMerging, setManualMerging] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerResults, setPickerResults] = useState<
    Array<{ id: string; first_name: string; last_name: string; email: string }>
  >([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  async function runPickerSearch() {
    const q = pickerSearch.trim();
    if (q.length < 2) {
      setPickerResults([]);
      return;
    }
    setPickerLoading(true);
    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(orgSlug)}/people?search=${encodeURIComponent(q)}&page_size=10`,
      );
      if (res.ok) {
        const data = (await res.json()) as {
          people?: Array<{
            id: string;
            first_name: string;
            last_name: string;
            email: string;
          }>;
        };
        setPickerResults(data.people ?? []);
      }
    } finally {
      setPickerLoading(false);
    }
  }

  async function refreshPairs() {
    const res = await fetch(`/api/orgs/${orgSlug}/people/duplicates?limit=50`);
    if (res.ok) {
      const data = (await res.json()) as { pairs?: DuplicatePair[] };
      setPairs(data.pairs ?? []);
    }
  }

  function openMergeDrawer(pair: DuplicatePair) {
    setActivePair({ primary: pair.person_a, secondary: pair.person_b });
    setOverrides({});
    setExtOverrides({});
    setConfirmed(false);
    setError(null);
    setFeedback(null);
  }

  function swapPrimarySecondary() {
    if (!activePair) return;
    setActivePair({
      primary: activePair.secondary,
      secondary: activePair.primary,
    });
    setOverrides({});
    setExtOverrides({});
  }

  async function handleConfirmMerge() {
    if (!activePair || !canMerge || !confirmed) return;
    setMerging(true);
    setError(null);
    setFeedback(null);

    const fieldOverrides: Record<string, unknown> = { ...overrides };
    if (Object.keys(extOverrides).length > 0) {
      fieldOverrides.external_ids = extOverrides;
    }

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_person_id: activePair.primary.id,
          secondary_person_id: activePair.secondary.id,
          field_overrides: fieldOverrides,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not merge these supporter records.");
        return;
      }
      setFeedback("Supporter records merged successfully.");
      setActivePair(null);
      await refreshPairs();
    } catch {
      setError("Network error while merging supporter records.");
    } finally {
      setMerging(false);
    }
  }

  async function handleManualMerge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canMerge) return;
    setManualMerging(true);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_person_id: manualPrimaryId.trim(),
          secondary_person_id: manualSecondaryId.trim(),
          field_overrides: {},
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not merge those supporter IDs.");
        return;
      }
      setFeedback("Supporter records merged by ID successfully.");
      setManualPrimaryId("");
      setManualSecondaryId("");
      await refreshPairs();
    } catch {
      setError("Network error while merging supporter records.");
    } finally {
      setManualMerging(false);
    }
  }

  const orMergedOptOuts = activePair
    ? {
        do_not_contact:
          activePair.primary.do_not_contact ||
          activePair.secondary.do_not_contact,
        do_not_call:
          activePair.primary.do_not_call || activePair.secondary.do_not_call,
        reminders_opt_out:
          activePair.primary.reminders_opt_out ||
          activePair.secondary.reminders_opt_out,
        broadcast_opt_out:
          activePair.primary.broadcast_opt_out ||
          activePair.secondary.broadcast_opt_out,
      }
    : null;

  const conflictingExternalSystems = activePair
    ? (() => {
        const pMap = new Map(
          activePair.primary.external_ids.map((e) => [e.system, e.external_id]),
        );
        const sMap = new Map(
          activePair.secondary.external_ids.map((e) => [e.system, e.external_id]),
        );
        const systems: Array<{ system: string; primaryVal: string; secondaryVal: string }> = [];
        for (const [system, pVal] of pMap.entries()) {
          const sVal = sMap.get(system);
          if (sVal && sVal !== pVal) {
            systems.push({ system, primaryVal: pVal, secondaryVal: sVal });
          }
        }
        return systems;
      })()
    : [];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
          Duplicate Supporters
        </h1>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          Review potential duplicate pairs (exact phone or same name with different email, up to 50 pairs). Merging preserves history, aliases old unsubscribe and referral links, and enforces conservative OR-merge on opt-outs.
        </p>

        {isSuspended ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            This workspace is currently suspended and read-only. You can review candidates, but merging is disabled.
          </p>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950"
          >
            {error}
          </p>
        ) : null}

        {feedback ? (
          <p
            role="status"
            className="mt-4 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
          >
            {feedback}
          </p>
        ) : null}

        {pairs.length === 0 ? (
          <div className="mt-5">
            <TaroEmptyState
              compact
              title="No duplicates spotted!"
              description="Your supporter directory looks spotless right now. You can still search below if you want to merge two specific records."
            />
          </div>
        ) : (
          <ul className="mt-5 space-y-3">
            {pairs.map((pair) => (
              <li
                key={`${pair.person_a.id}-${pair.person_b.id}`}
                className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--brand-primary-hover)] uppercase">
                    {pair.match_reason === "exact_phone"
                      ? "Exact Phone Match"
                      : "Same Name, Different Email"}
                  </span>
                  <button
                    type="button"
                    disabled={!canMerge}
                    onClick={() => openMergeDrawer(pair)}
                    className="inline-flex min-h-[36px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
                  >
                    Review &amp; Merge
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[pair.person_a, pair.person_b].map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-[var(--brand-border)] bg-white p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-[var(--brand-ink)]">
                          {p.first_name} {p.last_name}
                        </p>
                        {p.has_portal_account ? (
                          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-900 uppercase">
                            Portal
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 font-mono text-[var(--brand-muted)]">{p.email}</p>
                      <p className="font-mono text-[var(--brand-muted)]">
                        {p.phone ?? "No phone"}
                      </p>
                      <p className="mt-2 text-[var(--brand-muted)]">
                        {p.rsvp_count} RSVPs · {p.attended_count} attended · {p.activity_count} activities · {p.call_count} calls
                      </p>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Merge Drawer / Modal */}
      {activePair ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Merge duplicate supporters"
          className="rounded-2xl border-2 border-[var(--brand-primary)] bg-white p-6 shadow-lg"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-[var(--brand-ink)]">
                Merge Duplicate Supporters
              </h2>
              <p className="mt-1 text-xs text-[var(--brand-muted)]">
                Primary record survives; duplicate record is merged into it and deleted atomically.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={swapPrimarySecondary}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Swap Primary / Duplicate
              </button>
              <button
                type="button"
                onClick={() => setActivePair(null)}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              >
                Close
              </button>
            </div>
          </div>

          {orMergedOptOuts &&
          (orMergedOptOuts.do_not_contact ||
            orMergedOptOuts.do_not_call ||
            orMergedOptOuts.reminders_opt_out ||
            orMergedOptOuts.broadcast_opt_out) ? (
            <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
              <strong>Read-only opt-out merge:</strong> The surviving record will preserve all opt-out/DNC flags:{" "}
              {[
                orMergedOptOuts.do_not_contact ? "Do Not Contact" : null,
                orMergedOptOuts.do_not_call ? "Do Not Call" : null,
                orMergedOptOuts.reminders_opt_out ? "Reminders Opt-Out" : null,
                orMergedOptOuts.broadcast_opt_out ? "Broadcast Opt-Out" : null,
              ]
                .filter(Boolean)
                .join(", ")}
              .
            </div>
          ) : null}

          <div className="mt-4 space-y-2.5">
            {SCALAR_OVERRIDE_FIELDS.map(({ key, label }) => {
              const pVal = activePair.primary[key] ?? "";
              const sVal = activePair.secondary[key] ?? "";
              if (pVal === sVal) return null;
              const chosen = overrides[key] ?? "primary";
              return (
                <div
                  key={key}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-xs sm:grid-cols-3 sm:items-center"
                >
                  <span className="font-semibold text-[var(--brand-ink)]">{label}</span>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2.5 py-2">
                    <input
                      type="radio"
                      name={`override-${key}`}
                      checked={chosen === "primary"}
                      onChange={() =>
                        setOverrides((prev) => ({ ...prev, [key]: "primary" }))
                      }
                    />
                    <span className="truncate">{pVal || "(blank)"}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2.5 py-2">
                    <input
                      type="radio"
                      name={`override-${key}`}
                      checked={chosen === "secondary"}
                      onChange={() =>
                        setOverrides((prev) => ({ ...prev, [key]: "secondary" }))
                      }
                    />
                    <span className="truncate">{sVal || "(blank)"}</span>
                  </label>
                </div>
              );
            })}

            {conflictingExternalSystems.map(({ system, primaryVal, secondaryVal }) => {
              const chosen = extOverrides[system] ?? "primary";
              return (
                <div
                  key={`ext-${system}`}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3 text-xs sm:grid-cols-3 sm:items-center"
                >
                  <span className="font-semibold text-[var(--brand-ink)]">
                    External ID ({system})
                  </span>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2.5 py-2 font-mono">
                    <input
                      type="radio"
                      name={`ext-${system}`}
                      checked={chosen === "primary"}
                      onChange={() =>
                        setExtOverrides((prev) => ({ ...prev, [system]: "primary" }))
                      }
                    />
                    <span className="truncate">{primaryVal}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2.5 py-2 font-mono">
                    <input
                      type="radio"
                      name={`ext-${system}`}
                      checked={chosen === "secondary"}
                      onChange={() =>
                        setExtOverrides((prev) => ({ ...prev, [system]: "secondary" }))
                      }
                    />
                    <span className="truncate">{secondaryVal}</span>
                  </label>
                </div>
              );
            })}
          </div>

          <label className="mt-5 flex cursor-pointer items-start gap-2 text-xs text-[var(--brand-ink)]">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I confirm this merge is permanent. All RSVPs, activities, call logs, and aliases will move to{" "}
              <strong>
                {activePair.primary.first_name} {activePair.primary.last_name}
              </strong>
              .
            </span>
          </label>

          <div className="mt-4 flex items-center gap-3">
            <button
              type="button"
              disabled={!canMerge || !confirmed || merging}
              onClick={handleConfirmMerge}
              className="inline-flex min-h-[42px] items-center rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
            >
              {merging ? "Merging..." : "Confirm Merge"}
            </button>
          </div>
        </div>
      ) : null}

      {/* Search & Manual Merge Fallback */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-base font-bold text-[var(--brand-ink)]">
          Find &amp; Merge Two Supporters
        </h2>
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          Search by name or email to pick the primary and duplicate records without copying IDs.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runPickerSearch();
              }
            }}
            placeholder="Search supporters by name or email…"
            className="min-h-[40px] flex-1 rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
          <button
            type="button"
            disabled={pickerLoading || pickerSearch.trim().length < 2}
            onClick={() => void runPickerSearch()}
            className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
          >
            {pickerLoading ? "Searching…" : "Search"}
          </button>
        </div>

        {pickerResults.length > 0 ? (
          <ul className="mt-3 divide-y divide-[var(--brand-border)] rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)]">
            {pickerResults.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-[var(--brand-ink)]">
                    {p.first_name} {p.last_name}
                  </span>{" "}
                  <span className="text-[var(--brand-muted)]">· {p.email}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setManualPrimaryId(p.id)}
                    className={`rounded-md border px-2 py-1 font-semibold ${
                      manualPrimaryId === p.id
                        ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                        : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)]"
                    }`}
                  >
                    Primary
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualSecondaryId(p.id)}
                    className={`rounded-md border px-2 py-1 font-semibold ${
                      manualSecondaryId === p.id
                        ? "border-amber-600 bg-amber-600 text-white"
                        : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)]"
                    }`}
                  >
                    Duplicate
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <form
          onSubmit={handleManualMerge}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
        >
          <div>
            <label
              htmlFor="manual-primary-id"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Primary Person ID (survives)
            </label>
            <input
              id="manual-primary-id"
              required
              disabled={!canMerge}
              value={manualPrimaryId}
              onChange={(e) => setManualPrimaryId(e.target.value)}
              placeholder="UUID"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 font-mono text-xs focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="manual-secondary-id"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Duplicate Person ID (merged in)
            </label>
            <input
              id="manual-secondary-id"
              required
              disabled={!canMerge}
              value={manualSecondaryId}
              onChange={(e) => setManualSecondaryId(e.target.value)}
              placeholder="UUID"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 font-mono text-xs focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none disabled:bg-neutral-100"
            />
          </div>
          <button
            type="submit"
            disabled={!canMerge || manualMerging}
            className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-[var(--brand-border-strong)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
          >
            {manualMerging ? "Merging..." : "Merge by ID"}
          </button>
        </form>
      </section>
    </div>
  );
}
