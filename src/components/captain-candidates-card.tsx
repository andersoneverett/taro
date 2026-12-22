"use client";

import Link from "next/link";
import { useState } from "react";
import type { OrgStaffOwnerOption } from "@/lib/crm/supporter-data";

export interface CaptainCandidateRow {
  person_id: string;
  first_name: string;
  last_name: string;
  attended_shift_count: number;
  owner_person_id: string | null;
  next_action_at: string | null;
}

interface CaptainCandidatesCardProps {
  orgSlug: string;
  canWrite: boolean;
  canViewAllPeopleLink: boolean;
  candidates: CaptainCandidateRow[];
  staffOwners: OrgStaffOwnerOption[];
}

export function CaptainCandidatesCard({
  orgSlug,
  canWrite,
  canViewAllPeopleLink,
  candidates: initialCandidates,
  staffOwners,
}: CaptainCandidatesCardProps) {
  const [candidates, setCandidates] = useState(initialCandidates);
  const [drafts, setDrafts] = useState<
    Record<string, { owner: string; nextAction: string }>
  >(() => {
    const map: Record<string, { owner: string; nextAction: string }> = {};
    for (const c of initialCandidates) {
      map[c.person_id] = {
        owner: c.owner_person_id ?? "",
        nextAction: c.next_action_at ?? "",
      };
    }
    return map;
  });
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSave(personId: string) {
    if (!canWrite) return;
    const draft = drafts[personId] ?? { owner: "", nextAction: "" };
    setSavingId(personId);
    setSavedId(null);
    setError(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${personId}/assignment`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            owner_person_id: draft.owner || null,
            next_action_at: draft.nextAction || null,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        person?: {
          owner_person_id: string | null;
          next_action_at: string | null;
        };
      };
      if (!res.ok || !data.person) {
        setError(data.error ?? "Failed to update assignment.");
        return;
      }
      setCandidates((prev) =>
        prev.map((c) =>
          c.person_id === personId
            ? {
                ...c,
                owner_person_id: data.person!.owner_person_id,
                next_action_at: data.person!.next_action_at,
              }
            : c,
        ),
      );
      setSavedId(personId);
    } catch {
      setError("Network error while saving assignment.");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="mt-3 space-y-2">
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          {error}
        </p>
      ) : null}
      <ul className="space-y-2">
        {candidates.map((person) => {
          const draft = drafts[person.person_id] ?? {
            owner: person.owner_person_id ?? "",
            nextAction: person.next_action_at ?? "",
          };
          const ownerObj = staffOwners.find(
            (o) => o.person_id === person.owner_person_id,
          );
          return (
            <li
              key={person.person_id}
              className="rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2.5 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  href={`/app/${orgSlug}/people/${person.person_id}`}
                  className="font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  {person.first_name} {person.last_name}
                </Link>
                <span className="font-mono text-xs font-semibold text-[var(--brand-accent)]">
                  {person.attended_shift_count} shifts
                </span>
              </div>

              {canWrite ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Owner for ${person.first_name} ${person.last_name}`}
                    value={draft.owner}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [person.person_id]: {
                          ...draft,
                          owner: e.target.value,
                        },
                      }))
                    }
                    className="min-h-[34px] min-w-[140px] flex-1 rounded-md border border-[var(--brand-border)] bg-white px-2 text-xs"
                  >
                    <option value="">Unassigned</option>
                    {staffOwners.map((owner) => (
                      <option key={owner.person_id} value={owner.person_id}>
                        {owner.first_name} {owner.last_name} ({owner.role})
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    aria-label={`Next action date for ${person.first_name} ${person.last_name}`}
                    value={draft.nextAction}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [person.person_id]: {
                          ...draft,
                          nextAction: e.target.value,
                        },
                      }))
                    }
                    className="min-h-[34px] rounded-md border border-[var(--brand-border)] bg-white px-2 text-xs"
                  />
                  <button
                    type="button"
                    disabled={savingId === person.person_id}
                    onClick={() => void handleSave(person.person_id)}
                    className="min-h-[34px] rounded-md bg-[var(--brand-primary)] px-3 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    {savingId === person.person_id
                      ? "Saving..."
                      : savedId === person.person_id
                        ? "Saved"
                        : "Assign"}
                  </button>
                </div>
              ) : ownerObj || person.next_action_at ? (
                <p className="mt-1 text-xs text-[var(--brand-muted)]">
                  {ownerObj
                    ? `Owner: ${ownerObj.first_name} ${ownerObj.last_name}`
                    : "Owner: Unassigned"}
                  {person.next_action_at
                    ? ` · Next action: ${person.next_action_at}`
                    : ""}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canViewAllPeopleLink ? (
        <Link
          href={`/app/${orgSlug}/people`}
          className="inline-block pt-1 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
        >
          View all volunteers in People →
        </Link>
      ) : null}
    </div>
  );
}
