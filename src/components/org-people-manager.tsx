"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import type { OrgStaffOwnerOption } from "@/lib/crm/supporter-data";
import {
  formatPhoneDisplay,
  formatPipelineStageLabel,
  formatShortDate,
  formatShowRateDisplay,
  resolveEffectivePipelineStage,
} from "@/lib/ui/format";

export interface SupporterSummaryStats {
  total_supporters: number;
  volunteers: number;
  attended_volunteers: number;
  yard_sign_hosts: number;
  house_party_hosts: number;
  endorsements: number;
  pledged_donors: number | null;
  fulfilled_donors: number | null;
  pledged_total_cents: number | null;
  fulfilled_total_cents: number | null;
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
  attended_count: number;
  no_show_count: number;
  show_rate: number | null;
  is_repeat_volunteer: boolean;
  last_attended_on: string | null;
  upcoming_rsvp_count: number;
  activity_count: number;
  activity_types: string[];
  last_contacted_on: string | null;
  last_engaged_on: string;
  is_lapsed: boolean;
  source_code: string | null;
  ward_precinct: string | null;
  preferred_language: string | null;
  owner_person_id: string | null;
  next_action_at: string | null;
  pipeline_stage: string;
  do_not_call: boolean;
  do_not_contact: boolean;
  bad_email: boolean;
  bad_phone: boolean;
  preferred_contact_method: string | null;
  is_email_suppressed: boolean;
  is_contactable_email: boolean;
  is_contactable_phone: boolean;
  tag_ids: string[];
  engagement_stage?: string;
  next_follow_up_at?: string | null;
  next_follow_up_note?: string | null;
}

interface FollowUpQueueRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  owner_person_id: string | null;
  next_follow_up_at: string;
  next_follow_up_note: string | null;
  preferred_contact_method: string | null;
  do_not_contact: boolean;
  do_not_call: boolean;
}

const ENGAGEMENT_STAGE_META: Record<
  string,
  { label: string; className: string }
> = {
  new: {
    label: "New",
    className: "border-neutral-200 bg-neutral-50 text-neutral-700",
  },
  signed_up: {
    label: "Signed Up",
    className:
      "border-[var(--brand-accent)]/35 bg-[var(--brand-surface)] text-[var(--brand-ink)]",
  },
  active: {
    label: "Active",
    className: "border-emerald-200 bg-emerald-50 text-emerald-900",
  },
  core_leader: {
    label: "Core Leader",
    className:
      "border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] text-[var(--brand-primary)]",
  },
  lapsed: {
    label: "Lapsed",
    className: "border-amber-300 bg-amber-50 text-amber-950",
  },
};

export interface SupporterPagination {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
}

export interface SavedSegmentItem {
  id: string;
  name: string;
  description: string;
  filter_spec: Record<string, unknown>;
  requires_financial_access: boolean;
  match_count: number;
}

export interface SupporterTagItem {
  id: string;
  name: string;
  slug: string;
  color: string;
}

interface OrgPeopleManagerProps {
  orgSlug: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canExportCsv: boolean;
  canExportPeopleCsv?: boolean;
  canAccessFinancials: boolean;
  needsFinancialMfaStepUp: boolean;
  mfaStepUpHref: string;
  initialSummary: SupporterSummaryStats;
  initialPeople: SupporterDirectoryRow[];
  initialPagination: SupporterPagination;
  initialSegments: SavedSegmentItem[];
  initialTags: SupporterTagItem[];
  staffOwners: OrgStaffOwnerOption[];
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

type SortKey =
  | "last_engaged"
  | "show_rate"
  | "attended_count"
  | "next_action_at";

interface DirectoryFilters {
  tagId: string;
  sourceCode: string;
  pipelineStage: string;
  engagementStage: string;
  ownerPersonId: string;
  wardPrecinct: string;
  preferredLanguage: string;
  skill: string;
  availability: string;
  interest: string;
  repeatOnly: boolean;
  contactableChannel: "any" | "email" | "phone";
  includeDnc: boolean;
  sortBy: SortKey;
}

const EMPTY_FILTERS: DirectoryFilters = {
  tagId: "",
  sourceCode: "",
  pipelineStage: "",
  engagementStage: "",
  ownerPersonId: "",
  wardPrecinct: "",
  preferredLanguage: "",
  skill: "",
  availability: "",
  interest: "",
  repeatOnly: false,
  contactableChannel: "any",
  includeDnc: false,
  sortBy: "last_engaged",
};

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function buildSavedFilterSpec(
  activeFilter: FilterKey,
  lapsedDays: number,
  filters: DirectoryFilters,
): Record<string, unknown> {
  const spec: Record<string, unknown> = {};
  if (activeFilter !== "all") {
    spec.activity_type = activeFilter;
    if (activeFilter === "lapsed") {
      spec.lapsed_days = lapsedDays || 30;
    }
  }
  if (filters.tagId) spec.tag_ids = [filters.tagId];
  if (filters.sourceCode.trim()) spec.source_code = filters.sourceCode.trim();
  if (filters.pipelineStage) spec.pipeline_stage = filters.pipelineStage;
  if (filters.engagementStage) spec.engagement_stage = filters.engagementStage;
  if (filters.ownerPersonId) spec.owner_person_id = filters.ownerPersonId;
  if (filters.wardPrecinct.trim())
    spec.ward_precinct = filters.wardPrecinct.trim();
  if (filters.preferredLanguage.trim())
    spec.preferred_language = filters.preferredLanguage.trim();
  if (filters.skill.trim()) spec.skill = filters.skill.trim().toLowerCase();
  if (filters.availability.trim())
    spec.availability = filters.availability.trim().toLowerCase();
  if (filters.interest.trim())
    spec.interest = filters.interest.trim().toLowerCase();
  if (filters.repeatOnly) spec.repeat_only = true;
  if (filters.contactableChannel !== "any")
    spec.contactable_channel = filters.contactableChannel;
  // NEVER persist includeDnc in a reusable saved segment!
  return spec;
}

export function OrgPeopleManager({
  orgSlug,
  isSuspended,
  isReadOnlyPlatformAdmin,
  canWrite,
  canDelete,
  canExportCsv,
  canExportPeopleCsv = false,
  canAccessFinancials,
  needsFinancialMfaStepUp,
  mfaStepUpHref,
  initialSummary,
  initialPeople,
  initialPagination,
  initialSegments,
  initialTags,
  staffOwners,
}: OrgPeopleManagerProps) {
  const [summary, setSummary] = useState<SupporterSummaryStats>(initialSummary);
  const [people, setPeople] = useState<SupporterDirectoryRow[]>(initialPeople);
  const [pagination, setPagination] =
    useState<SupporterPagination>(initialPagination);
  const [segments, setSegments] = useState<SavedSegmentItem[]>(initialSegments);
  const [tags, setTags] = useState<SupporterTagItem[]>(initialTags);

  const [activeFilter, setActiveFilter] = useState<FilterKey>("all");
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [filters, setFilters] = useState<DirectoryFilters>(EMPTY_FILTERS);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [loading, setLoading] = useState(false);

  // Add supporter modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Saved segment modal & actions
  const [showSaveSegmentModal, setShowSaveSegmentModal] = useState(false);
  const [segName, setSegName] = useState("");
  const [segDesc, setSegDesc] = useState("");
  const [segBusy, setSegBusy] = useState(false);
  const [segError, setSegError] = useState<string | null>(null);
  const [renamingSegmentId, setRenamingSegmentId] = useState<string | null>(
    null,
  );
  const [renameSegName, setRenameSegName] = useState("");

  // Collapsible Segments & Tag manager panels
  const [showSegmentsPanel, setShowSegmentsPanel] = useState(false);
  const [showTagManager, setShowTagManager] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("#5B3E8C");
  const [tagBusy, setTagBusy] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);

  // Inline quick-assign drafts for lapsed rows
  const [assignDrafts, setAssignDrafts] = useState<
    Record<string, { owner: string; nextAction: string }>
  >({});
  const [assignSavingId, setAssignSavingId] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Batch C3b: Follow-Up Queue view state
  const [viewMode, setViewMode] = useState<"directory" | "follow_ups">(
    "directory",
  );
  const [followUpBucket, setFollowUpBucket] = useState<
    "overdue" | "today" | "upcoming" | "all"
  >("overdue");
  const [followUpOwner, setFollowUpOwner] = useState<
    "all" | "me" | "unassigned"
  >("all");
  const [followUps, setFollowUps] = useState<FollowUpQueueRow[]>([]);
  const [followUpsLoading, setFollowUpsLoading] = useState(false);

  // Batch C3b: Bulk selection & actions bar
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<
    "add_tags" | "remove_tags" | "assign_owner" | "set_follow_up"
  >("add_tags");
  const [bulkTagId, setBulkTagId] = useState("");
  const [bulkOwnerId, setBulkOwnerId] = useState("");
  const [bulkFollowUpDate, setBulkFollowUpDate] = useState("");
  const [bulkFollowUpNote, setBulkFollowUpNote] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [seedingStarters, setSeedingStarters] = useState(false);

  async function loadFollowUps(
    nextBucket: "overdue" | "today" | "upcoming" | "all" = followUpBucket,
    nextOwner: "all" | "me" | "unassigned" = followUpOwner,
  ) {
    setFollowUpsLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        bucket: nextBucket,
        owner: nextOwner,
      });
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/follow-ups?${qs.toString()}`,
        { cache: "no-store" },
      );
      const data = (await res.json()) as {
        follow_ups?: FollowUpQueueRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load follow-up queue.");
        return;
      }
      setFollowUps(data.follow_ups ?? []);
    } catch {
      setError("Network error while loading follow-up queue.");
    } finally {
      setFollowUpsLoading(false);
    }
  }

  async function handleSeedStarterSegments() {
    if (!canWrite) return;
    setSeedingStarters(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/segments/seed-starters`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        error?: string;
        created_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Could not add starter segments.");
        return;
      }
      await refreshSegments();
      setFeedback(
        data.created_count
          ? `Added ${data.created_count} starter segment${data.created_count === 1 ? "" : "s"}.`
          : "Starter segments are already in place.",
      );
    } catch {
      setError("Network error while adding starter segments.");
    } finally {
      setSeedingStarters(false);
    }
  }

  function toggleRowSelection(personId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(personId)) {
        next.delete(personId);
      } else {
        next.add(personId);
      }
      return next;
    });
  }

  function toggleSelectAllVisible() {
    const visibleIds = people.map((p) => p.person_id);
    const allSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleIds));
    }
  }

  async function handleBulkSubmit() {
    if (!canWrite || selectedIds.size === 0) return;
    const personIds = [...selectedIds];
    const payload: Record<string, unknown> = {
      person_ids: personIds,
      action: bulkAction,
    };

    if (bulkAction === "add_tags" || bulkAction === "remove_tags") {
      if (!bulkTagId) {
        setError("Choose a tag for this bulk action.");
        return;
      }
      payload.tag_ids = [bulkTagId];
    } else if (bulkAction === "assign_owner") {
      payload.owner_person_id = bulkOwnerId || null;
    } else if (bulkAction === "set_follow_up") {
      if (!bulkFollowUpDate) {
        setError("Choose a follow-up date for this bulk action.");
        return;
      }
      payload.next_follow_up_at = new Date(
        `${bulkFollowUpDate}T12:00:00Z`,
      ).toISOString();
      if (bulkFollowUpNote.trim()) {
        payload.next_follow_up_note = bulkFollowUpNote.trim();
      }
    }

    setBulkBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        updated_count?: number;
      };
      if (!res.ok) {
        setError(data.error ?? "Bulk update failed.");
        return;
      }
      setSelectedIds(new Set());
      setBulkFollowUpDate("");
      setBulkFollowUpNote("");
      setFeedback(
        `Updated ${data.updated_count ?? personIds.length} supporter${
          (data.updated_count ?? personIds.length) === 1 ? "" : "s"
        }.`,
      );
      await fetchDirectory({
        filter: activeFilter,
        search: appliedSearch,
        page: pagination.page,
        segmentId: activeSegmentId,
        dirFilters: filters,
      });
    } catch {
      setError("Network error while applying bulk update.");
    } finally {
      setBulkBusy(false);
    }
  }

  const tagMap = new Map(tags.map((t) => [t.id, t]));
  const activeSegment =
    segments.find((s) => s.id === activeSegmentId) ?? null;

  async function refreshSegments() {
    const res = await fetch(`/api/orgs/${orgSlug}/segments`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as { segments?: SavedSegmentItem[] };
    if (data.segments) setSegments(data.segments);
  }

  async function refreshTags() {
    const res = await fetch(`/api/orgs/${orgSlug}/tags`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { tags?: SupporterTagItem[] };
    if (data.tags) setTags(data.tags);
  }

  async function fetchDirectory(params: {
    filter: FilterKey;
    search: string;
    page: number;
    segmentId: string | null;
    dirFilters: DirectoryFilters;
  }) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        type: params.filter,
        lapsed_days: String(summary.lapsed_days || 30),
        page: String(params.page),
        page_size: String(pagination.page_size || 25),
        sort_by: params.dirFilters.sortBy,
      });
      if (params.search.trim()) {
        qs.set("search", params.search.trim());
      }
      if (params.dirFilters.includeDnc) {
        qs.set("include_dnc", "true");
      }
      if (params.segmentId) {
        qs.set("segment_id", params.segmentId);
      } else {
        if (params.dirFilters.tagId)
          qs.set("tag_ids", params.dirFilters.tagId);
        if (params.dirFilters.sourceCode.trim())
          qs.set("source_code", params.dirFilters.sourceCode.trim());
        if (params.dirFilters.pipelineStage)
          qs.set("pipeline_stage", params.dirFilters.pipelineStage);
        if (params.dirFilters.engagementStage)
          qs.set("engagement_stage", params.dirFilters.engagementStage);
        if (params.dirFilters.ownerPersonId)
          qs.set("owner_person_id", params.dirFilters.ownerPersonId);
        if (params.dirFilters.wardPrecinct.trim())
          qs.set("ward_precinct", params.dirFilters.wardPrecinct.trim());
        if (params.dirFilters.preferredLanguage.trim())
          qs.set(
            "preferred_language",
            params.dirFilters.preferredLanguage.trim(),
          );
        if (params.dirFilters.skill.trim())
          qs.set("skill", params.dirFilters.skill.trim());
        if (params.dirFilters.availability.trim())
          qs.set("availability", params.dirFilters.availability.trim());
        if (params.dirFilters.interest.trim())
          qs.set("interest", params.dirFilters.interest.trim());
        if (params.dirFilters.repeatOnly) qs.set("repeat_only", "true");
        if (params.dirFilters.contactableChannel !== "any") {
          qs.set("contactable_channel", params.dirFilters.contactableChannel);
        }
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
    setActiveSegmentId(null);
    void fetchDirectory({
      filter: next,
      search: appliedSearch,
      page: 1,
      segmentId: null,
      dirFilters: filters,
    });
  }

  function handleSelectSegment(segmentId: string | null) {
    setActiveSegmentId(segmentId);
    const nextFilter: FilterKey = segmentId ? "all" : activeFilter;
    const nextDirFilters = segmentId
      ? { ...EMPTY_FILTERS, sortBy: filters.sortBy, includeDnc: filters.includeDnc }
      : filters;
    setActiveFilter(nextFilter);
    setFilters(nextDirFilters);
    void fetchDirectory({
      filter: nextFilter,
      search: appliedSearch,
      page: 1,
      segmentId,
      dirFilters: nextDirFilters,
    });
  }

  function updateFilter<K extends keyof DirectoryFilters>(
    key: K,
    value: DirectoryFilters[K],
  ) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    const clearsSegment = key !== "sortBy" && key !== "includeDnc";
    const nextSeg = clearsSegment ? null : activeSegmentId;
    if (clearsSegment) setActiveSegmentId(null);
    void fetchDirectory({
      filter: activeFilter,
      search: appliedSearch,
      page: 1,
      segmentId: nextSeg,
      dirFilters: next,
    });
  }

  function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = searchInput.trim();
    setAppliedSearch(trimmed);
    void fetchDirectory({
      filter: activeFilter,
      search: trimmed,
      page: 1,
      segmentId: activeSegmentId,
      dirFilters: filters,
    });
  }

  function handleClearSearch() {
    setSearchInput("");
    setAppliedSearch("");
    void fetchDirectory({
      filter: activeFilter,
      search: "",
      page: 1,
      segmentId: activeSegmentId,
      dirFilters: filters,
    });
  }

  async function handleSaveSegment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setSegBusy(true);
    setSegError(null);
    setFeedback(null);
    try {
      const filterSpec = buildSavedFilterSpec(
        activeFilter,
        summary.lapsed_days,
        filters,
      );
      const res = await fetch(`/api/orgs/${orgSlug}/segments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: segName,
          description: segDesc,
          filter_spec: filterSpec,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        segment?: { id: string };
      };
      if (!res.ok) {
        setSegError(data.error ?? "Failed to save segment.");
        return;
      }
      setSegName("");
      setSegDesc("");
      setShowSaveSegmentModal(false);
      setFeedback("Saved segment created.");
      await refreshSegments();
    } catch {
      setSegError("Network error while saving segment.");
    } finally {
      setSegBusy(false);
    }
  }

  async function handleRenameSegment(seg: SavedSegmentItem) {
    if (!canWrite || !renameSegName.trim()) return;
    setSegBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/segments/${seg.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: renameSegName.trim(),
          description: seg.description,
          filter_spec: seg.filter_spec,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to rename segment.");
        return;
      }
      setRenamingSegmentId(null);
      setFeedback("Segment renamed.");
      await refreshSegments();
    } catch {
      setError("Network error while renaming segment.");
    } finally {
      setSegBusy(false);
    }
  }

  async function handleDeleteSegment(segId: string) {
    if (!canWrite) return;
    setSegBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/segments/${segId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete segment.");
        return;
      }
      setFeedback("Segment deleted.");
      if (activeSegmentId === segId) {
        setActiveSegmentId(null);
        await fetchDirectory({
          filter: "all",
          search: appliedSearch,
          page: 1,
          segmentId: null,
          dirFilters: filters,
        });
      }
      await refreshSegments();
    } catch {
      setError("Network error while deleting segment.");
    } finally {
      setSegBusy(false);
    }
  }

  async function handleCreateTag(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setTagBusy(true);
    setTagError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newTagName, color: newTagColor }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setTagError(data.error ?? "Failed to create tag.");
        return;
      }
      setNewTagName("");
      setFeedback("Tag created.");
      await refreshTags();
    } catch {
      setTagError("Network error while creating tag.");
    } finally {
      setTagBusy(false);
    }
  }

  async function handleDeleteTag(tagId: string) {
    if (!canWrite) return;
    setTagBusy(true);
    setTagError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/tags/${tagId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        setTagError(
          data.code === "tag_in_use"
            ? "Cannot delete: this tag is used by one or more saved segments."
            : (data.error ?? "Failed to delete tag."),
        );
        return;
      }
      setFeedback("Tag deleted.");
      if (filters.tagId === tagId) {
        updateFilter("tagId", "");
      }
      await refreshTags();
    } catch {
      setTagError("Network error while deleting tag.");
    } finally {
      setTagBusy(false);
    }
  }

  async function handleQuickAssign(person: SupporterDirectoryRow) {
    if (!canWrite) return;
    const draft = assignDrafts[person.person_id] ?? {
      owner: person.owner_person_id ?? "",
      nextAction: person.next_action_at ?? "",
    };
    setAssignSavingId(person.person_id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.person_id}/assignment`,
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
        setError(data.error ?? "Failed to save assignment.");
        return;
      }
      setPeople((prev) =>
        prev.map((row) =>
          row.person_id === person.person_id
            ? {
                ...row,
                owner_person_id: data.person!.owner_person_id,
                next_action_at: data.person!.next_action_at,
              }
            : row,
        ),
      );
      setFeedback("Owner & next action updated.");
    } catch {
      setError("Network error while updating assignment.");
    } finally {
      setAssignSavingId(null);
    }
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
      await Promise.all([
        fetchDirectory({
          filter: activeFilter,
          search: appliedSearch,
          page: 1,
          segmentId: activeSegmentId,
          dirFilters: filters,
        }),
        refreshSegments(),
      ]);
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
      await Promise.all([
        fetchDirectory({
          filter: activeFilter,
          search: appliedSearch,
          page: pagination.page,
          segmentId: activeSegmentId,
          dirFilters: filters,
        }),
        refreshSegments(),
      ]);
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
            count: summary.pledged_donors + (summary.fulfilled_donors ?? 0),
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
            Unified volunteer and supporter directory with segments, tags,
            reliability signals, and follow-up tracking.
            {isReadOnlyPlatformAdmin
              ? " Read-only operator view."
              : isSuspended
                ? " Org is suspended: exports remain enabled, edits and deletions are disabled."
                : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowSegmentsPanel((v) => !v)}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Segments ({segments.length})
          </button>
          <button
            type="button"
            onClick={() => setShowTagManager((v) => !v)}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Tags ({tags.length})
          </button>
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
          {canExportPeopleCsv || canExportCsv ? (
            <details className="relative">
              <summary className="inline-flex min-h-[42px] cursor-pointer list-none items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-4 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]">
                Export ▾
              </summary>
              <div className="absolute right-0 z-20 mt-1.5 w-56 rounded-xl border border-[var(--brand-border)] bg-white p-1.5 shadow-lg">
                {canExportPeopleCsv ? (
                  <>
                    <a
                      href={`/api/orgs/${orgSlug}/exports/people.csv?format=standard${
                        activeSegmentId
                          ? `&segment_id=${encodeURIComponent(activeSegmentId)}`
                          : ""
                      }`}
                      className="block rounded-lg px-3 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                    >
                      Standard CSV
                    </a>
                    <a
                      href={`/api/orgs/${orgSlug}/exports/people.csv?format=action_network${
                        activeSegmentId
                          ? `&segment_id=${encodeURIComponent(activeSegmentId)}`
                          : ""
                      }`}
                      className="block rounded-lg px-3 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                    >
                      Action Network CSV
                    </a>
                  </>
                ) : null}
                {canExportCsv ? (
                  <a
                    href={`/api/orgs/${orgSlug}/people/export.csv`}
                    className="block rounded-lg px-3 py-2 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  >
                    Full People + RSVPs CSV
                  </a>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>
      </div>

      {/* View Mode Tabs: Directory vs Follow-Up Queue */}
      <div
        className="inline-flex rounded-xl border border-[var(--brand-border)] bg-white p-1 shadow-sm"
        role="tablist"
        aria-label="People view mode"
      >
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "directory"}
          onClick={() => setViewMode("directory")}
          className={`min-h-[38px] rounded-lg px-4 text-xs font-semibold transition-colors ${
            viewMode === "directory"
              ? "bg-[var(--brand-primary)] text-white"
              : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Supporter Directory
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "follow_ups"}
          onClick={() => {
            setViewMode("follow_ups");
            void loadFollowUps(followUpBucket, followUpOwner);
          }}
          className={`min-h-[38px] rounded-lg px-4 text-xs font-semibold transition-colors ${
            viewMode === "follow_ups"
              ? "bg-[var(--brand-primary)] text-white"
              : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Follow-Up Queue
        </button>
      </div>

      {/* Financial Pledge vs Fulfilled KPIs (strictly gated) */}
      {canAccessFinancials &&
      summary.pledged_total_cents !== null &&
      summary.fulfilled_total_cents !== null ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-[var(--brand-border)] bg-white px-5 py-4 shadow-sm">
            <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Outstanding Pledged
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {formatCurrency(summary.pledged_total_cents)}
            </p>
            <p className="text-xs text-[var(--brand-muted)]">
              {summary.pledged_donors ?? 0} donor
              {summary.pledged_donors === 1 ? "" : "s"} with planned pledges
            </p>
          </div>
          <div
            className={`rounded-2xl border px-5 py-4 shadow-sm ${
              summary.fulfilled_total_cents > 0
                ? "border-emerald-200 bg-emerald-50/70"
                : "border-[var(--brand-border)] bg-white"
            }`}
          >
            <p
              className={`text-xs font-bold tracking-wider uppercase ${
                summary.fulfilled_total_cents > 0
                  ? "text-emerald-900"
                  : "text-[var(--brand-muted)]"
              }`}
            >
              Fulfilled Pledges
            </p>
            <p
              className={`mt-1 text-2xl font-bold ${
                summary.fulfilled_total_cents > 0
                  ? "text-emerald-950"
                  : "text-[var(--brand-ink)]"
              }`}
            >
              {formatCurrency(summary.fulfilled_total_cents)}
            </p>
            <p
              className={`text-xs ${
                summary.fulfilled_total_cents > 0
                  ? "text-emerald-900"
                  : "text-[var(--brand-muted)]"
              }`}
            >
              {summary.fulfilled_donors ?? 0} donor
              {summary.fulfilled_donors === 1 ? "" : "s"} fulfilled
            </p>
          </div>
        </div>
      ) : null}

      {needsFinancialMfaStepUp ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-950">
          <span>
            You have Call Time / Donor access. Verify 2FA to view Pledged vs
            Fulfilled totals, financial segments, and donor records.
          </span>
          <Link
            href={mfaStepUpHref}
            className="inline-flex min-h-[36px] items-center rounded-lg bg-amber-900 px-3.5 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Verify 2FA
          </Link>
        </div>
      ) : null}

      {/* Tag Manager Panel */}
      {showTagManager ? (
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[var(--brand-ink)]">
              Organization Tags
            </h2>
            <button
              type="button"
              onClick={() => setShowTagManager(false)}
              className="text-xs font-medium text-[var(--brand-muted)] hover:underline"
            >
              Close
            </button>
          </div>
          {tagError ? (
            <p
              role="alert"
              className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
            >
              {tagError}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {tags.length === 0 ? (
              <p className="text-xs text-[var(--brand-muted)]">No tags yet.</p>
            ) : (
              tags.map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-1 text-xs font-semibold text-[var(--brand-ink)]"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: tag.color }}
                  />
                  {tag.name}
                  {canWrite ? (
                    <InlineConfirmButton
                      label="Delete Tag"
                      ariaLabel={`Delete tag ${tag.name}`}
                      confirmLabel={`Delete "${tag.name}" — removes from all supporters`}
                      abortLabel="Keep Tag"
                      busyLabel="Deleting..."
                      size="md"
                      busy={tagBusy}
                      onConfirm={() => handleDeleteTag(tag.id)}
                      className="ml-1"
                    />
                  ) : null}
                </span>
              ))
            )}
          </div>
          {canWrite ? (
            <form
              onSubmit={handleCreateTag}
              className="mt-3 flex flex-wrap items-center gap-2"
            >
              <input
                required
                maxLength={40}
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="New tag name (e.g. Ward 4 Captain)"
                className="min-h-[38px] min-w-[200px] flex-1 rounded-lg border border-[var(--brand-border)] px-3 text-xs"
              />
              <input
                type="color"
                aria-label="Tag color"
                value={newTagColor}
                onChange={(e) => setNewTagColor(e.target.value)}
                className="h-[38px] w-12 cursor-pointer rounded-lg border border-[var(--brand-border)] bg-white p-1"
              />
              <button
                type="submit"
                disabled={tagBusy}
                className="min-h-[38px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                Add Tag
              </button>
            </form>
          ) : null}
        </section>
      ) : null}

      {/* Collapsible Saved Segments Panel */}
      {showSegmentsPanel || activeSegment ? (
      <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Saved Segments
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {canWrite ? (
              <>
                <button
                  type="button"
                  disabled={seedingStarters}
                  onClick={() => void handleSeedStarterSegments()}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
                >
                  {seedingStarters ? "Adding..." : "Add Starter Segments"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSegError(null);
                    setShowSaveSegmentModal(true);
                  }}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
                >
                  + Save Current Filter as Segment
                </button>
              </>
            ) : null}
            {!activeSegment ? (
              <button
                type="button"
                onClick={() => setShowSegmentsPanel(false)}
                className="text-xs font-medium text-[var(--brand-muted)] hover:underline"
              >
                Close
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {segments.length === 0 ? (
            <p className="text-xs text-[var(--brand-muted)]">
              No saved segments yet. Open Filters below and save a reusable segment.
            </p>
          ) : (
            segments.map((seg) => {
              const isSelected = activeSegmentId === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() =>
                    handleSelectSegment(isSelected ? null : seg.id)
                  }
                  className={`inline-flex min-h-[36px] items-center gap-2 rounded-full border px-3 text-xs font-semibold transition-colors ${
                    isSelected
                      ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                      : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  }`}
                >
                  <span>{seg.name}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      isSelected
                        ? "bg-white/20 text-white"
                        : "bg-white text-[var(--brand-primary)]"
                    }`}
                  >
                    {seg.match_count}
                  </span>
                </button>
              );
            })
          )}
        </div>
        {activeSegment && canWrite ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--brand-border)] pt-3 text-xs">
            {renamingSegmentId === activeSegment.id ? (
              <>
                <input
                  value={renameSegName}
                  onChange={(e) => setRenameSegName(e.target.value)}
                  maxLength={80}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
                />
                <button
                  type="button"
                  disabled={segBusy}
                  onClick={() => void handleRenameSegment(activeSegment)}
                  className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3 font-semibold text-white"
                >
                  Save Name
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingSegmentId(null)}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-2.5"
                >
                  Discard Changes
                </button>
              </>
            ) : (
              <>
                <span className="text-[var(--brand-muted)]">
                  Active segment: <strong>{activeSegment.name}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRenamingSegmentId(activeSegment.id);
                    setRenameSegName(activeSegment.name);
                  }}
                  className="rounded-md border border-[var(--brand-border)] px-2.5 py-1 font-semibold hover:bg-[var(--brand-surface)]"
                >
                  Rename
                </button>
                <InlineConfirmButton
                  label="Delete Segment"
                  confirmLabel={`Delete "${activeSegment.name}" — removes saved filter`}
                  abortLabel="Keep Segment"
                  busyLabel="Deleting..."
                  busy={segBusy}
                  onConfirm={() => handleDeleteSegment(activeSegment.id)}
                />
              </>
            )}
          </div>
        ) : null}
      </div>
      ) : null}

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

      {/* Follow-Up Queue View */}
      {viewMode === "follow_ups" ? (
        <section className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Follow-up due bucket">
              {(["overdue", "today", "upcoming", "all"] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => {
                    setFollowUpBucket(b);
                    void loadFollowUps(b, followUpOwner);
                  }}
                  className={`min-h-[36px] rounded-full border px-3.5 text-xs font-semibold capitalize ${
                    followUpBucket === b
                      ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                      : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  }`}
                >
                  {b}
                </button>
              ))}
            </div>
            <select
              aria-label="Filter follow-ups by owner"
              value={followUpOwner}
              onChange={(e) => {
                const next = e.target.value as "all" | "me" | "unassigned";
                setFollowUpOwner(next);
                void loadFollowUps(followUpBucket, next);
              }}
              className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)]"
            >
              <option value="all">All Owners</option>
              <option value="me">Assigned to Me</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </div>

          {followUpsLoading ? (
            <p className="text-sm text-[var(--brand-muted)]">Loading follow-ups…</p>
          ) : followUps.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--brand-border)] p-8 text-center text-sm text-[var(--brand-muted)]">
              No follow-ups in this bucket.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--brand-border)] rounded-xl border border-[var(--brand-border)]">
              {followUps.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/app/${orgSlug}/people/${row.id}`}
                        className="font-bold text-[var(--brand-primary)] hover:underline"
                      >
                        {row.first_name} {row.last_name}
                      </Link>
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                        Due {new Date(row.next_follow_up_at).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                      {row.email}
                      {row.phone ? ` · ${formatPhoneDisplay(row.phone)}` : ""}
                    </p>
                    {!isReadOnlyPlatformAdmin && row.next_follow_up_note ? (
                      <p className="mt-1 text-xs text-[var(--brand-ink)]">
                        {row.next_follow_up_note}
                      </p>
                    ) : null}
                  </div>
                  <Link
                    href={`/app/${orgSlug}/people/${row.id}`}
                    className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  >
                    Open Profile
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {/* Search, Sort & Collapsible Filters */}
      {viewMode === "directory" ? (() => {
        const activeFilterCount =
          (activeFilter !== "all" ? 1 : 0) +
          (activeSegmentId ? 1 : 0) +
          (filters.tagId ? 1 : 0) +
          (filters.sourceCode.trim() ? 1 : 0) +
          (filters.pipelineStage ? 1 : 0) +
          (filters.engagementStage ? 1 : 0) +
          (filters.ownerPersonId ? 1 : 0) +
          (filters.wardPrecinct.trim() ? 1 : 0) +
          (filters.preferredLanguage.trim() ? 1 : 0) +
          (filters.skill.trim() ? 1 : 0) +
          (filters.availability.trim() ? 1 : 0) +
          (filters.interest.trim() ? 1 : 0) +
          (filters.repeatOnly ? 1 : 0) +
          (filters.contactableChannel !== "any" ? 1 : 0) +
          (filters.includeDnc ? 1 : 0);
        return (
      <div className="space-y-3 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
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
            className="min-h-[44px] min-w-[220px] flex-1 rounded-xl border border-[var(--brand-border)] bg-white px-4 text-sm text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
          <select
            aria-label="Sort supporters"
            value={filters.sortBy}
            onChange={(e) =>
              updateFilter("sortBy", e.target.value as SortKey)
            }
            className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)]"
          >
            <option value="last_engaged">Sort: Last Engaged</option>
            <option value="show_rate">Sort: Show Rate (3+ shifts)</option>
            <option value="attended_count">Sort: Attended Shifts</option>
            <option value="next_action_at">Sort: Next Action Due</option>
          </select>
          <button
            type="button"
            aria-expanded={showMoreFilters}
            onClick={() => setShowMoreFilters((v) => !v)}
            className={`min-h-[44px] rounded-xl border px-3.5 text-xs font-semibold transition-colors ${
              activeFilterCount > 0
                ? "border-[var(--brand-primary)] bg-[var(--brand-surface)] text-[var(--brand-primary)]"
                : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            }`}
          >
            {showMoreFilters ? "Hide Filters" : "Filters"}
            {activeFilterCount > 0 ? ` (${activeFilterCount} active)` : ""}
          </button>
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
              className="min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Clear Search
            </button>
          ) : null}
        </form>

        {activeFilterCount > 0 && !showMoreFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2 text-xs">
            <span className="text-[var(--brand-ink)]">
              Active filters: <strong>{activeFilterCount}</strong>
              {activeSegment ? ` · Segment: ${activeSegment.name}` : ""}
              {activeFilter !== "all" ? ` · Category: ${filterPills.find((p) => p.key === activeFilter)?.label ?? activeFilter}` : ""}
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveFilter("all");
                setActiveSegmentId(null);
                const reset = { ...EMPTY_FILTERS, sortBy: filters.sortBy };
                setFilters(reset);
                void fetchDirectory({
                  filter: "all",
                  search: appliedSearch,
                  page: 1,
                  segmentId: null,
                  dirFilters: reset,
                });
              }}
              className="font-semibold text-[var(--brand-primary)] hover:underline"
            >
              Clear all filters
            </button>
          </div>
        ) : null}

        {showMoreFilters ? (
          <div className="space-y-3 border-t border-[var(--brand-border)] pt-3">
            <div
              className="flex flex-wrap gap-2"
              role="tablist"
              aria-label="Supporter filters"
            >
              {filterPills.map((pill) => {
                const active = !activeSegmentId && activeFilter === pill.key;
                const classes = active
                  ? pill.highlight
                    ? "border-amber-800 bg-amber-800 text-white shadow-sm"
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

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--brand-muted)]">
                <input
                  type="checkbox"
                  checked={filters.includeDnc}
                  onChange={(e) => updateFilter("includeDnc", e.target.checked)}
                  className="h-4 w-4 accent-[var(--brand-primary)]"
                />
                Include Do Not Contact / blocked emails (view-only)
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--brand-muted)]">
                <input
                  type="checkbox"
                  checked={filters.repeatOnly}
                  onChange={(e) => updateFilter("repeatOnly", e.target.checked)}
                  className="h-4 w-4 accent-[var(--brand-primary)]"
                />
                Repeat volunteers (2+ attended)
              </label>
            </div>
          </div>
        ) : null}

        {showMoreFilters ? (
          <div className="grid gap-3 border-t border-[var(--brand-border)] pt-3 sm:grid-cols-2 lg:grid-cols-4">
            <select
              aria-label="Filter by tag"
              value={filters.tagId}
              onChange={(e) => updateFilter("tagId", e.target.value)}
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All Tags</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by pipeline stage"
              value={filters.pipelineStage}
              onChange={(e) => updateFilter("pipelineStage", e.target.value)}
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All Pipeline Stages</option>
              <option value="prospect">Prospect</option>
              <option value="active">Active</option>
              <option value="leader">Leader</option>
              <option value="inactive">Inactive</option>
            </select>
            <select
              aria-label="Filter by engagement stage"
              value={filters.engagementStage}
              onChange={(e) => updateFilter("engagementStage", e.target.value)}
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All Engagement Stages</option>
              <option value="new">New</option>
              <option value="signed_up">Signed Up</option>
              <option value="active">Active</option>
              <option value="core_leader">Core Leader</option>
              <option value="lapsed">Lapsed</option>
            </select>
            <select
              aria-label="Filter by owner"
              value={filters.ownerPersonId}
              onChange={(e) => updateFilter("ownerPersonId", e.target.value)}
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">All Owners</option>
              {staffOwners.map((o) => (
                <option key={o.person_id} value={o.person_id}>
                  {o.first_name} {o.last_name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by contactable channel"
              value={filters.contactableChannel}
              onChange={(e) =>
                updateFilter(
                  "contactableChannel",
                  e.target.value as "any" | "email" | "phone",
                )
              }
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="any">Any Channel</option>
              <option value="email">Contactable by Email</option>
              <option value="phone">Contactable by Phone</option>
            </select>
            <input
              aria-label="Filter by source code"
              value={filters.sourceCode}
              onChange={(e) => updateFilter("sourceCode", e.target.value)}
              placeholder="Source code"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
            <input
              aria-label="Filter by ward or precinct"
              value={filters.wardPrecinct}
              onChange={(e) => updateFilter("wardPrecinct", e.target.value)}
              placeholder="Ward / Precinct"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
            <input
              aria-label="Filter by preferred language"
              value={filters.preferredLanguage}
              onChange={(e) =>
                updateFilter("preferredLanguage", e.target.value)
              }
              placeholder="Language (e.g. es)"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
            <input
              aria-label="Filter by skill"
              value={filters.skill}
              onChange={(e) => updateFilter("skill", e.target.value)}
              placeholder="Skill (e.g. spanish)"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
            <input
              aria-label="Filter by availability"
              value={filters.availability}
              onChange={(e) => updateFilter("availability", e.target.value)}
              placeholder="Availability (e.g. weekends)"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
            <input
              aria-label="Filter by interest"
              value={filters.interest}
              onChange={(e) => updateFilter("interest", e.target.value)}
              placeholder="Interest (e.g. housing)"
              className="min-h-[38px] rounded-lg border border-[var(--brand-border)] px-2.5 text-xs"
            />
          </div>
        ) : null}
      </div>
        );
      })() : null}

      {/* Bulk Actions Bar */}
      {viewMode === "directory" && canWrite && selectedIds.size > 0 ? (
        <section className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] p-4 shadow-sm">
          <span className="text-xs font-bold text-[var(--brand-ink)]">
            {selectedIds.size} selected
          </span>
          <select
            aria-label="Bulk action"
            value={bulkAction}
            onChange={(e) =>
              setBulkAction(
                e.target.value as
                  | "add_tags"
                  | "remove_tags"
                  | "assign_owner"
                  | "set_follow_up",
              )
            }
            className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-semibold"
          >
            <option value="add_tags">Add Tag</option>
            <option value="remove_tags">Remove Tag</option>
            <option value="assign_owner">Assign Owner</option>
            <option value="set_follow_up">Set Follow-Up Date</option>
          </select>

          {bulkAction === "add_tags" || bulkAction === "remove_tags" ? (
            <select
              aria-label="Select tag for bulk update"
              value={bulkTagId}
              onChange={(e) => setBulkTagId(e.target.value)}
              className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">Choose tag…</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          ) : null}

          {bulkAction === "assign_owner" ? (
            <select
              aria-label="Select owner for bulk update"
              value={bulkOwnerId}
              onChange={(e) => setBulkOwnerId(e.target.value)}
              className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
            >
              <option value="">Unassigned</option>
              {staffOwners.map((o) => (
                <option key={o.person_id} value={o.person_id}>
                  {o.first_name} {o.last_name}
                </option>
              ))}
            </select>
          ) : null}

          {bulkAction === "set_follow_up" ? (
            <>
              <input
                type="date"
                aria-label="Bulk follow-up date"
                value={bulkFollowUpDate}
                onChange={(e) => setBulkFollowUpDate(e.target.value)}
                className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
              />
              <input
                type="text"
                maxLength={300}
                aria-label="Bulk follow-up note"
                value={bulkFollowUpNote}
                onChange={(e) => setBulkFollowUpNote(e.target.value)}
                placeholder="Note (optional)"
                className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs"
              />
            </>
          ) : null}

          <button
            type="button"
            disabled={
              bulkBusy ||
              ((bulkAction === "add_tags" || bulkAction === "remove_tags") &&
                !bulkTagId) ||
              (bulkAction === "set_follow_up" && !bulkFollowUpDate)
            }
            onClick={() => void handleBulkSubmit()}
            className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
          >
            {bulkBusy ? "Applying..." : "Apply"}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-ink)]"
          >
            Clear
          </button>
        </section>
      ) : null}

      {/* Directory Rows */}
      {viewMode !== "directory" ? null : loading ? (
        <p className="text-sm text-[var(--brand-muted)]">
          Loading supporters...
        </p>
      ) : people.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center">
          <p className="text-sm font-medium text-[var(--brand-ink)]">
            No supporters match your current filter.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--brand-border)] overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          {canWrite && people.length > 0 ? (
            <li className="flex items-center gap-2 bg-[var(--brand-canvas)] px-5 py-2.5 text-xs text-[var(--brand-muted)]">
              <input
                type="checkbox"
                aria-label="Select all visible supporters"
                checked={
                  people.length > 0 &&
                  people.every((p) => selectedIds.has(p.person_id))
                }
                onChange={toggleSelectAllVisible}
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>Select all on this page ({people.length})</span>
            </li>
          ) : null}
          {people.map((person) => {
            const draft = assignDrafts[person.person_id] ?? {
              owner: person.owner_person_id ?? "",
              nextAction: person.next_action_at ?? "",
            };
            const stageMeta = person.engagement_stage
              ? ENGAGEMENT_STAGE_META[person.engagement_stage]
              : undefined;
            return (
              <li
                key={person.person_id}
                className="space-y-2.5 px-5 py-4 hover:bg-[var(--brand-canvas)]/50"
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
                  {canWrite ? (
                    <input
                      type="checkbox"
                      aria-label={`Select ${person.first_name} ${person.last_name}`}
                      checked={selectedIds.has(person.person_id)}
                      onChange={() => toggleRowSelection(person.person_id)}
                      className="h-4 w-4 shrink-0 accent-[var(--brand-primary)]"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/app/${orgSlug}/people/${person.person_id}`}
                        className="truncate text-sm font-bold text-[var(--brand-primary)] hover:underline"
                      >
                        {person.first_name} {person.last_name}
                      </Link>
                      {stageMeta ? (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${stageMeta.className}`}
                        >
                          {stageMeta.label}
                        </span>
                      ) : null}
                      <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-muted)]">
                        {formatPipelineStageLabel(
                          resolveEffectivePipelineStage(
                            person.pipeline_stage,
                            person.attended_count,
                          ),
                        )}
                      </span>
                      {person.is_repeat_volunteer ? (
                        <span className="inline-flex rounded-full border border-[var(--brand-primary)]/35 bg-[var(--brand-surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-primary-hover)] uppercase">
                          Repeat
                        </span>
                      ) : null}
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
                      {person.do_not_contact ? (
                        <span className="inline-flex rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-900 uppercase">
                          Do not contact
                        </span>
                      ) : null}
                      {person.is_email_suppressed ? (
                        <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-800 uppercase">
                          Email Suppressed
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
                      {person.phone ? ` · ${formatPhoneDisplay(person.phone)}` : ""}
                      {person.ward_precinct ? ` · ${person.ward_precinct}` : ""}
                      {person.source_code ? ` · Source: ${person.source_code}` : ""}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--brand-muted)]">
                      <span className="rounded-md bg-[var(--brand-canvas)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">
                        Attended: {person.attended_count}
                      </span>
                      {(() => {
                        const sr = formatShowRateDisplay(
                          person.attended_count,
                          person.no_show_count,
                        );
                        return sr ? (
                          <span className="rounded-md bg-[var(--brand-canvas)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">
                            Show Rate: {sr.value} ({sr.shortDetail})
                          </span>
                        ) : null;
                      })()}
                      <span className="rounded-md bg-[var(--brand-canvas)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">
                        Upcoming: {person.upcoming_rsvp_count}
                      </span>
                      <span>·</span>
                      <span>Last engaged: {formatShortDate(person.last_engaged_on)}</span>
                      {person.last_contacted_on ? (
                        <>
                          <span>·</span>
                          <span>
                            Last contacted: {formatShortDate(person.last_contacted_on)}
                          </span>
                        </>
                      ) : null}
                      {person.tag_ids.map((tid) => {
                        const tag = tagMap.get(tid);
                        if (!tag) return null;
                        return (
                          <span
                            key={tid}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--brand-border)] bg-white px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-ink)]"
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                            {tag.name}
                          </span>
                        );
                      })}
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
                              : "Delete Supporter"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[36px] rounded-lg border border-[var(--brand-border)] px-3 text-xs font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                          >
                            Keep Supporter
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
                </div>

                {/* Inline Quick-Assign on Lapsed rows */}
                {person.is_lapsed && canWrite ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs">
                    <span className="font-semibold text-amber-950">
                      Quick-Assign Follow-Up:
                    </span>
                    <select
                      aria-label={`Assign owner for ${person.first_name} ${person.last_name}`}
                      value={draft.owner}
                      onChange={(e) =>
                        setAssignDrafts((prev) => ({
                          ...prev,
                          [person.person_id]: {
                            ...draft,
                            owner: e.target.value,
                          },
                        }))
                      }
                      className="min-h-[32px] rounded-md border border-amber-300 bg-white px-2 text-xs"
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
                        setAssignDrafts((prev) => ({
                          ...prev,
                          [person.person_id]: {
                            ...draft,
                            nextAction: e.target.value,
                          },
                        }))
                      }
                      className="min-h-[32px] rounded-md border border-amber-300 bg-white px-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={assignSavingId === person.person_id}
                      onClick={() => void handleQuickAssign(person)}
                      className="min-h-[32px] rounded-md bg-amber-900 px-3 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                    >
                      {assignSavingId === person.person_id
                        ? "Saving..."
                        : "Save Assignment"}
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {viewMode === "directory" && pagination.total_pages > 1 ? (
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
                  segmentId: activeSegmentId,
                  dirFilters: filters,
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
                  segmentId: activeSegmentId,
                  dirFilters: filters,
                })
              }
              className="min-h-[34px] rounded-lg border border-[var(--brand-border)] px-3 font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      ) : null}

      {/* Save Segment Modal */}
      {showSaveSegmentModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-segment-heading"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-xl">
            <h2
              id="save-segment-heading"
              className="text-lg font-bold text-[var(--brand-ink)]"
            >
              Save Segment
            </h2>
            {filters.includeDnc ? (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                Note: The view-only &ldquo;Include Do Not Contact / blocked emails&rdquo;
                toggle is never saved into reusable segments.
              </p>
            ) : null}
            <form onSubmit={handleSaveSegment} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Segment Name
                </label>
                <input
                  required
                  maxLength={80}
                  value={segName}
                  onChange={(e) => setSegName(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-[var(--brand-border)] px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Description (optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={segDesc}
                  onChange={(e) => setSegDesc(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--brand-border)] px-3 py-2 text-sm"
                />
              </div>
              {segError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
                >
                  {segError}
                </p>
              ) : null}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSaveSegmentModal(false)}
                  className="min-h-[40px] rounded-xl border border-[var(--brand-border)] px-4 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={segBusy}
                  className="min-h-[40px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {segBusy ? "Saving..." : "Save Segment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Add Supporter Modal */}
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
                  Phone (optional, e.g. +12025550123)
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
