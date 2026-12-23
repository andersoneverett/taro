"use client";

import { useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import {
  DEBRIEF_ISSUE_TAGS,
  DEBRIEF_TURNOUT_VIBES,
  type DebriefIssueTag,
  type DebriefTurnoutVibe,
} from "@/lib/validation/calling";

export interface ShiftDebriefItem {
  id: string;
  author_user_id: string | null;
  field_log_id: string | null;
  event_id: string | null;
  shift_id: string | null;
  debrief_date: string;
  ward_precinct: string | null;
  turnout_vibe: DebriefTurnoutVibe;
  issue_tags: DebriefIssueTag[];
  issue_notes: string;
  turf_blockers: string;
  standout_volunteers: string;
  general_notes: string;
  created_at: string;
  updated_at: string;
}

interface EventOption {
  id: string;
  title: string;
}

interface ShiftOption {
  id: string;
  event_id: string;
  starts_at: string;
}

interface ShiftDebriefsPanelProps {
  orgSlug: string;
  isSuspended: boolean;
  role: "admin" | "organizer" | "platform_admin";
  currentUserId: string;
  todayDate: string;
  events: EventOption[];
  shifts: ShiftOption[];
  initialDebriefs: ShiftDebriefItem[];
  initialTotal?: number;
}

const ISSUE_TAG_LABELS: Record<DebriefIssueTag, string> = {
  economy_cost_of_living: "Economy & Cost of Living",
  housing: "Housing",
  education_schools: "Education & Schools",
  healthcare: "Healthcare",
  taxes: "Taxes",
  public_safety: "Public Safety",
  transit_infrastructure: "Transit & Infrastructure",
  environment_climate: "Environment & Climate",
  voting_rights: "Voting Rights",
  local_services: "Local Services",
  other: "Other",
};

const VIBE_BADGES: Record<DebriefTurnoutVibe, string> = {
  strong: "border-emerald-300 bg-emerald-50 text-emerald-900",
  steady: "border-amber-300 bg-amber-50 text-amber-950",
  tough: "border-red-200 bg-red-50 text-red-900",
};

interface DebriefDraft {
  debrief_date: string;
  turnout_vibe: DebriefTurnoutVibe;
  ward_precinct: string;
  event_id: string;
  shift_id: string;
  issue_tags: DebriefIssueTag[];
  issue_notes: string;
  turf_blockers: string;
  standout_volunteers: string;
  general_notes: string;
}

function emptyDraft(todayDate: string): DebriefDraft {
  return {
    debrief_date: todayDate,
    turnout_vibe: "steady",
    ward_precinct: "",
    event_id: "",
    shift_id: "",
    issue_tags: [],
    issue_notes: "",
    turf_blockers: "",
    standout_volunteers: "",
    general_notes: "",
  };
}

export function ShiftDebriefsPanel({
  orgSlug,
  isSuspended,
  role,
  currentUserId,
  todayDate,
  events,
  shifts,
  initialDebriefs,
  initialTotal,
}: ShiftDebriefsPanelProps) {
  const [debriefs, setDebriefs] = useState<ShiftDebriefItem[]>(initialDebriefs);
  const [totalCount, setTotalCount] = useState<number>(
    initialTotal ?? initialDebriefs.length,
  );
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createDraft, setCreateDraft] = useState<DebriefDraft>(() =>
    emptyDraft(todayDate),
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<DebriefDraft>(() =>
    emptyDraft(todayDate),
  );
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);

  const canCreate = !isSuspended && (role === "admin" || role === "organizer");
  const canDeleteAny = !isSuspended && role === "admin";

  function toggleTag(
    draft: DebriefDraft,
    tag: DebriefIssueTag,
    setter: (next: DebriefDraft) => void,
  ) {
    if (draft.issue_tags.includes(tag)) {
      setter({
        ...draft,
        issue_tags: draft.issue_tags.filter((t) => t !== tag),
      });
      return;
    }
    if (draft.issue_tags.length >= 6) {
      setBanner({
        kind: "error",
        text: "Select at most 6 issue tags per debrief.",
      });
      return;
    }
    setter({ ...draft, issue_tags: [...draft.issue_tags, tag] });
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!canCreate) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/debriefs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          debrief_date: createDraft.debrief_date,
          turnout_vibe: createDraft.turnout_vibe,
          ward_precinct: createDraft.ward_precinct.trim() || null,
          event_id: createDraft.event_id || null,
          shift_id:
            createDraft.event_id && createDraft.shift_id
              ? createDraft.shift_id
              : null,
          issue_tags: createDraft.issue_tags,
          issue_notes: createDraft.issue_notes,
          turf_blockers: createDraft.turf_blockers,
          standout_volunteers: createDraft.standout_volunteers,
          general_notes: createDraft.general_notes,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        debrief?: ShiftDebriefItem;
      };
      if (!res.ok || !data.debrief) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to save shift debrief.",
        });
        return;
      }
      setDebriefs((prev) => [data.debrief!, ...prev]);
      setTotalCount((prev) => prev + 1);
      setCreateDraft(emptyDraft(todayDate));
      setShowCreateForm(false);
      setBanner({ kind: "success", text: "Shift debrief saved." });
    } catch {
      setBanner({ kind: "error", text: "Network error saving debrief." });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit(debriefId: string) {
    if (!canCreate) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/debriefs/${debriefId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          debrief_date: editDraft.debrief_date,
          turnout_vibe: editDraft.turnout_vibe,
          ward_precinct: editDraft.ward_precinct.trim() || null,
          event_id: editDraft.event_id || null,
          shift_id:
            editDraft.event_id && editDraft.shift_id
              ? editDraft.shift_id
              : null,
          issue_tags: editDraft.issue_tags,
          issue_notes: editDraft.issue_notes,
          turf_blockers: editDraft.turf_blockers,
          standout_volunteers: editDraft.standout_volunteers,
          general_notes: editDraft.general_notes,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        debrief?: ShiftDebriefItem;
      };
      if (!res.ok || !data.debrief) {
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to update debrief.",
        });
        return;
      }
      setDebriefs((prev) =>
        prev.map((d) => (d.id === debriefId ? data.debrief! : d)),
      );
      setEditingId(null);
      setBanner({ kind: "success", text: "Shift debrief updated." });
    } catch {
      setBanner({ kind: "error", text: "Network error updating debrief." });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(debriefId: string) {
    if (!canDeleteAny) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/debriefs/${debriefId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setBanner({
          kind: "error",
          text: data.error ?? "Failed to delete debrief.",
        });
        return;
      }
      setDebriefs((prev) => prev.filter((d) => d.id !== debriefId));
      setBanner({ kind: "success", text: "Shift debrief deleted." });
    } catch {
      setBanner({ kind: "error", text: "Network error deleting debrief." });
    } finally {
      setBusy(false);
    }
  }

  function renderFormFields(
    draft: DebriefDraft,
    setter: (next: DebriefDraft) => void,
  ) {
    const filteredShifts = draft.event_id
      ? shifts.filter((s) => s.event_id === draft.event_id)
      : [];
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Debrief Date
            <input
              type="date"
              required
              max={todayDate}
              value={draft.debrief_date}
              onChange={(e) =>
                setter({ ...draft, debrief_date: e.target.value })
              }
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm font-normal"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Turnout Vibe
            <select
              value={draft.turnout_vibe}
              onChange={(e) =>
                setter({
                  ...draft,
                  turnout_vibe: e.target.value as DebriefTurnoutVibe,
                })
              }
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm font-normal"
            >
              {DEBRIEF_TURNOUT_VIBES.map((v) => (
                <option key={v} value={v}>
                  {v.charAt(0).toUpperCase() + v.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Ward / Precinct (optional)
            <input
              value={draft.ward_precinct}
              maxLength={64}
              onChange={(e) =>
                setter({ ...draft, ward_precinct: e.target.value })
              }
              placeholder="e.g. Ward 4 Pct 2"
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm font-normal"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Event (optional)
            <select
              value={draft.event_id}
              onChange={(e) =>
                setter({ ...draft, event_id: e.target.value, shift_id: "" })
              }
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm font-normal"
            >
              <option value="">None</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          </label>
        </div>

        {filteredShifts.length > 0 ? (
          <label className="block max-w-sm text-xs font-semibold text-[var(--brand-ink)]">
            Shift (optional)
            <select
              value={draft.shift_id}
              onChange={(e) => setter({ ...draft, shift_id: e.target.value })}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm font-normal"
            >
              <option value="">No specific shift</option>
              {filteredShifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {new Date(s.starts_at).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div>
          <p className="text-xs font-semibold text-[var(--brand-ink)]">
            Issue Themes ({draft.issue_tags.length}/6 — only aggregate counts of these tags appear in the Weekly Digest)
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {DEBRIEF_ISSUE_TAGS.map((tag) => {
              const active = draft.issue_tags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(draft, tag, setter)}
                  className={`min-h-[32px] rounded-full border px-3 text-xs font-medium transition-colors ${
                    active
                      ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                      : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  }`}
                >
                  {ISSUE_TAG_LABELS[tag]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Issue Notes (internal only)
            <textarea
              rows={2}
              maxLength={1000}
              value={draft.issue_notes}
              onChange={(e) =>
                setter({ ...draft, issue_notes: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-sm font-normal"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Turf Blockers (internal only)
            <textarea
              rows={2}
              maxLength={1000}
              value={draft.turf_blockers}
              onChange={(e) =>
                setter({ ...draft, turf_blockers: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-sm font-normal"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Standout Volunteers (internal only, never emailed)
            <textarea
              rows={2}
              maxLength={1000}
              value={draft.standout_volunteers}
              onChange={(e) =>
                setter({ ...draft, standout_volunteers: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-sm font-normal"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            General Notes (internal only)
            <textarea
              rows={2}
              maxLength={2000}
              value={draft.general_notes}
              onChange={(e) =>
                setter({ ...draft, general_notes: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-2 text-sm font-normal"
            />
          </label>
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--brand-ink)]">
            Shift Debriefs
          </h2>
          <p className="mt-0.5 text-sm text-[var(--brand-muted)]">
            Capture turnout vibe, controlled issue themes (aggregated in the Weekly Digest), and internal team field notes.
          </p>
          {totalCount > debriefs.length ? (
            <p className="mt-1 text-xs font-medium text-[var(--brand-muted)]">
              Showing latest {debriefs.length} of {totalCount.toLocaleString()} debriefs
            </p>
          ) : null}
        </div>
        {canCreate ? (
          <button
            type="button"
            onClick={() => setShowCreateForm((prev) => !prev)}
            className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
          >
            {showCreateForm ? "Close Form" : "+ Log Shift Debrief"}
          </button>
        ) : null}
      </div>

      {banner ? (
        <div
          role={banner.kind === "error" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-2.5 text-sm ${
            banner.kind === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      {canCreate && showCreateForm ? (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
        >
          <h3 className="text-sm font-bold text-[var(--brand-ink)]">
            Log Shift Debrief
          </h3>
          {renderFormFields(createDraft, setCreateDraft)}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save Debrief"}
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)]"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {debriefs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--brand-border)] p-6 text-center text-sm text-[var(--brand-muted)]">
          No shift debriefs logged yet.
        </p>
      ) : (
        <ul className="space-y-3">
          {debriefs.map((d) => {
            const canEdit =
              !isSuspended &&
              (role === "admin" ||
                (role === "organizer" && d.author_user_id === currentUserId));
            const isEditing = editingId === d.id;
            return (
              <li
                key={d.id}
                className="rounded-xl border border-[var(--brand-border)] bg-white p-4"
              >
                {isEditing ? (
                  <div className="space-y-3">
                    {renderFormFields(editDraft, setEditDraft)}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveEdit(d.id)}
                        className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white disabled:opacity-50"
                      >
                        Save Changes
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-3.5 text-xs font-semibold"
                      >
                        Discard Changes
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-[var(--brand-ink)]">
                          {d.debrief_date}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-bold uppercase ${VIBE_BADGES[d.turnout_vibe]}`}
                        >
                          {d.turnout_vibe}
                        </span>
                        {d.ward_precinct ? (
                          <span className="rounded-full bg-[var(--brand-surface)] px-2 py-0.5 text-xs font-medium text-[var(--brand-ink)]">
                            {d.ward_precinct}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex gap-2">
                        {canEdit ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(d.id);
                              setEditDraft({
                                debrief_date: d.debrief_date,
                                turnout_vibe: d.turnout_vibe,
                                ward_precinct: d.ward_precinct ?? "",
                                event_id: d.event_id ?? "",
                                shift_id: d.shift_id ?? "",
                                issue_tags: d.issue_tags,
                                issue_notes: d.issue_notes,
                                turf_blockers: d.turf_blockers,
                                standout_volunteers: d.standout_volunteers,
                                general_notes: d.general_notes,
                              });
                            }}
                            className="min-h-[32px] rounded-lg border border-[var(--brand-border)] px-3 text-xs font-semibold hover:bg-[var(--brand-surface)]"
                          >
                            Edit
                          </button>
                        ) : null}
                        {canDeleteAny ? (
                          <InlineConfirmButton
                            label="Delete Debrief"
                            confirmLabel="Delete debrief — removes this record"
                            abortLabel="Keep Debrief"
                            busyLabel="Deleting..."
                            busy={busy}
                            onConfirm={() => handleDelete(d.id)}
                          />
                        ) : null}
                      </div>
                    </div>

                    {d.issue_tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {d.issue_tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand-primary)]"
                          >
                            {ISSUE_TAG_LABELS[tag] ?? tag}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                      {d.issue_notes ? (
                        <p>
                          <strong>Issues:</strong> {d.issue_notes}
                        </p>
                      ) : null}
                      {d.turf_blockers ? (
                        <p>
                          <strong>Turf blockers:</strong> {d.turf_blockers}
                        </p>
                      ) : null}
                      {d.standout_volunteers ? (
                        <p>
                          <strong>Standout volunteers:</strong>{" "}
                          {d.standout_volunteers}
                        </p>
                      ) : null}
                      {d.general_notes ? (
                        <p className="sm:col-span-2">
                          <strong>Notes:</strong> {d.general_notes}
                        </p>
                      ) : null}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
