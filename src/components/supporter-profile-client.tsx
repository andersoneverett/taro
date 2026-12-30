"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import { useUnsavedChangesWarning } from "@/hooks/use-unsaved-changes-warning";
import type {
  OrgStaffOwnerOption,
  StaffPersonProjection,
  SupporterEngagementSummary,
  SupporterReliabilitySummary,
} from "@/lib/crm/supporter-data";
import {
  formatPipelineStageLabel,
  formatRsvpStatusLabel,
  formatShiftTimeRange,
  formatShowRateDisplay,
  resolveEffectivePipelineStage,
} from "@/lib/ui/format";

export interface ProfileRsvpItem {
  id: string;
  status: string;
  shift_id: string;
  event_id: string;
  created_at: string;
  updated_at: string;
  shift: {
    id: string;
    starts_at: string;
    ends_at: string;
    status: string;
  };
  event: {
    id: string;
    title: string;
    event_type: string;
    location_type: string;
    status: string;
  };
}

export interface ProfileActivityItem {
  id: string;
  org_id: string;
  person_id: string;
  activity_type: string;
  status: string;
  occurred_on: string;
  fulfilled_on: string | null;
  title: string;
  notes: string;
  amount_cents: number | null;
  visibility: string;
  created_by: string | null;
  created_by_person_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileTagItem {
  id: string;
  name: string;
  slug: string;
  color: string;
}

export interface ProfileExternalIdItem {
  id: string;
  system: string;
  external_id: string;
  created_at: string;
  updated_at: string;
}

export interface ProfileContactability {
  do_not_call: boolean;
  do_not_call_at: string | null;
  do_not_contact: boolean;
  do_not_contact_at: string | null;
  bad_email: boolean;
  bad_phone: boolean;
  preferred_contact_method: string | null;
  reminders_opt_out: boolean;
  is_email_suppressed: boolean;
  is_contactable_email: boolean;
  is_contactable_phone: boolean;
}

interface OffsetPagination {
  offset: number;
  limit: number;
  total_count: number;
  has_more: boolean;
}

export interface ProfileCallHistoryItem {
  id: string;
  session_id: string;
  session_title: string;
  session_type: string;
  disposition: string;
  notes: string;
  callback_at: string | null;
  pledge_amount_cents: number | null;
  rsvp_shift_id: string | null;
  created_at: string;
}

interface SupporterProfileClientProps {
  orgSlug: string;
  orgTimezone: string;
  orgToday: string;
  isSuspended: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canClearDnc: boolean;
  canAccessFinancials: boolean;
  needsFinancialMfaStepUp: boolean;
  mfaStepUpHref: string;
  initialPerson: StaffPersonProjection;
  recruitedCount?: number;
  initialPortalActivated: boolean;
  initialReferralUrl: string | null;
  initialTags: ProfileTagItem[];
  orgTags: ProfileTagItem[];
  initialExternalIds: ProfileExternalIdItem[];
  referrer: { id: string; first_name: string; last_name: string } | null;
  staffOwners: OrgStaffOwnerOption[];
  initialReliability: SupporterReliabilitySummary;
  initialContactability: ProfileContactability;
  initialEngagement: SupporterEngagementSummary;
  initialRsvps: ProfileRsvpItem[];
  initialRsvpsPagination: OffsetPagination;
  initialActivities: ProfileActivityItem[];
  initialActivitiesPagination: OffsetPagination;
  initialCallHistory?: ProfileCallHistoryItem[];
}

const ACTIVITY_LABELS: Record<string, string> = {
  yard_sign: "Yard Sign",
  house_party: "House Party",
  donation_pledge: "Donation Pledge",
  endorsement: "Endorsement",
  outreach_touch: "Outreach Touch",
  custom: "Custom Activity",
};

const EXTERNAL_SYSTEM_LABELS: Record<string, string> = {
  van: "VAN ID",
  action_network: "Action Network ID",
  actblue: "ActBlue ID",
  ngp: "NGP ID",
};

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function isPledgeLapsed(act: ProfileActivityItem, orgToday: string): boolean {
  if (act.activity_type !== "donation_pledge" || act.status !== "planned") {
    return false;
  }
  const [oy, om, od] = act.occurred_on.split("-").map(Number);
  const [ty, tm, td] = orgToday.split("-").map(Number);
  const diffDays =
    (Date.UTC(ty!, tm! - 1, td!) - Date.UTC(oy!, om! - 1, od!)) / 86_400_000;
  return diffDays > 30;
}

function formatActivityStatusLabel(act: ProfileActivityItem): string {
  if (act.activity_type === "donation_pledge") {
    if (act.status === "planned") return "Pledged";
    if (act.status === "completed") return "Fulfilled";
    return "Canceled";
  }
  return act.status;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SupporterProfileClient({
  orgSlug,
  orgTimezone,
  orgToday,
  isSuspended,
  canWrite,
  canDelete,
  canClearDnc,
  canAccessFinancials,
  needsFinancialMfaStepUp,
  mfaStepUpHref,
  initialPerson,
  recruitedCount = 0,
  initialPortalActivated,
  initialReferralUrl,
  initialTags,
  orgTags,
  initialExternalIds,
  referrer,
  staffOwners,
  initialReliability,
  initialContactability,
  initialEngagement,
  initialRsvps,
  initialRsvpsPagination,
  initialActivities,
  initialActivitiesPagination,
  initialCallHistory = [],
}: SupporterProfileClientProps) {
  const router = useRouter();
  const [person, setPerson] = useState(initialPerson);
  const [portalActivated] = useState(initialPortalActivated);
  const [referralUrl, setReferralUrl] = useState<string | null>(
    initialReferralUrl,
  );
  const [assignedTagIds, setAssignedTagIds] = useState<string[]>(
    initialTags.map((t) => t.id),
  );
  const [externalIds, setExternalIds] = useState(initialExternalIds);
  const [reliability, setReliability] = useState(initialReliability);
  const [contactability, setContactability] = useState(initialContactability);
  const [engagement, setEngagement] = useState(initialEngagement);
  const [rsvps, setRsvps] = useState(initialRsvps);
  const [rsvpsPage, setRsvpsPage] = useState(initialRsvpsPagination);
  const [activities, setActivities] = useState(initialActivities);
  const [activitiesPage, setActivitiesPage] = useState(
    initialActivitiesPagination,
  );

  // Contact / notes
  const [editingContact, setEditingContact] = useState(false);
  const [firstName, setFirstName] = useState(person.first_name);
  const [lastName, setLastName] = useState(person.last_name);
  const [phone, setPhone] = useState(person.phone ?? "");
  const [notes, setNotes] = useState(person.notes);
  const [savingProfile, setSavingProfile] = useState(false);
  const [confirmDeletePerson, setConfirmDeletePerson] = useState(false);

  // Batch C3b: Log Touch + Set Next Follow-Up form
  const [showTouchForm, setShowTouchForm] = useState(false);
  const [touchTitle, setTouchTitle] = useState("Check-in call");
  const [touchNotes, setTouchNotes] = useState("");
  const [touchFollowUpDate, setTouchFollowUpDate] = useState("");
  const [touchFollowUpNote, setTouchFollowUpNote] = useState("");
  const [touchClearFollowUp, setTouchClearFollowUp] = useState(false);
  const [touchBusy, setTouchBusy] = useState(false);

  // Structured fields, ownership & pipeline
  const [wardPrecinct, setWardPrecinct] = useState(person.ward_precinct ?? "");
  const [preferredLanguage, setPreferredLanguage] = useState(
    person.preferred_language ?? "",
  );
  const [skillsText, setSkillsText] = useState(
    (person.skills ?? []).join(", "),
  );
  const [availabilityText, setAvailabilityText] = useState(
    (person.availability ?? []).join(", "),
  );
  const [interestsText, setInterestsText] = useState(
    (person.interests ?? []).join(", "),
  );
  const [ownerPersonId, setOwnerPersonId] = useState(
    person.owner_person_id ?? "",
  );
  const [nextActionAt, setNextActionAt] = useState(person.next_action_at ?? "");
  const [pipelineStage, setPipelineStage] = useState(
    person.pipeline_stage ?? "prospect",
  );

  // Contactability draft
  const [doNotCall, setDoNotCall] = useState(contactability.do_not_call);
  const [doNotContact, setDoNotContact] = useState(
    contactability.do_not_contact,
  );
  const [badEmail, setBadEmail] = useState(contactability.bad_email);
  const [badPhone, setBadPhone] = useState(contactability.bad_phone);
  const [preferredContactMethod, setPreferredContactMethod] = useState(
    contactability.preferred_contact_method ?? "",
  );

  // External IDs drafts
  const [extDrafts, setExtDrafts] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const e of initialExternalIds) map[e.system] = e.external_id;
    return map;
  });
  const [extBusySystem, setExtBusySystem] = useState<string | null>(null);
  const [referralBusy, setReferralBusy] = useState(false);
  const [tagsBusy, setTagsBusy] = useState(false);

  // Log activity form
  const [actType, setActType] = useState("outreach_touch");
  const [actStatus, setActStatus] = useState<
    "completed" | "planned" | "cancelled"
  >("completed");
  const [actDate, setActDate] = useState(orgToday);
  const [actDueAt, setActDueAt] = useState("");
  const [actFulfilledOn, setActFulfilledOn] = useState(orgToday);
  const [actTitle, setActTitle] = useState("");
  const [actAmountDollars, setActAmountDollars] = useState("");
  const [actVisibility, setActVisibility] = useState<
    "staff_only" | "supporter_visible"
  >("staff_only");
  const [actNotes, setActNotes] = useState("");
  const [busyActivity, setBusyActivity] = useState(false);

  // Edit activity form
  const [editingActivityId, setEditingActivityId] = useState<string | null>(
    null,
  );
  const [editActStatus, setEditActStatus] = useState<
    "completed" | "planned" | "cancelled"
  >("completed");
  const [editActDate, setEditActDate] = useState("");
  const [editActFulfilledOn, setEditActFulfilledOn] = useState("");
  const [editActTitle, setEditActTitle] = useState("");
  const [editActAmountDollars, setEditActAmountDollars] = useState("");
  const [editActVisibility, setEditActVisibility] = useState<
    "staff_only" | "supporter_visible"
  >("staff_only");
  const [editActNotes, setEditActNotes] = useState("");

  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const visibleExternalSystems = canAccessFinancials
    ? ["van", "action_network", "actblue", "ngp"]
    : ["van", "action_network"];

  const effectivePipelineStage = resolveEffectivePipelineStage(
    person.pipeline_stage,
    reliability.attended_count,
  );
  const showRateDisplay = formatShowRateDisplay(
    reliability.attended_count,
    reliability.no_show_count,
  );

  const isContactDirty =
    canWrite &&
    editingContact &&
    (firstName !== person.first_name ||
      lastName !== person.last_name ||
      phone !== (person.phone ?? ""));

  const isContactPrefsDirty =
    canWrite &&
    (doNotCall !== contactability.do_not_call ||
      doNotContact !== contactability.do_not_contact ||
      badEmail !== contactability.bad_email ||
      badPhone !== contactability.bad_phone ||
      preferredContactMethod !== (contactability.preferred_contact_method ?? ""));

  const isFieldsDirty =
    canWrite &&
    (pipelineStage !== (person.pipeline_stage ?? "prospect") ||
      ownerPersonId !== (person.owner_person_id ?? "") ||
      nextActionAt !== (person.next_action_at ?? "") ||
      wardPrecinct !== (person.ward_precinct ?? "") ||
      preferredLanguage !== (person.preferred_language ?? "") ||
      skillsText !== (person.skills ?? []).join(", ") ||
      availabilityText !== (person.availability ?? []).join(", ") ||
      interestsText !== (person.interests ?? []).join(", "));

  const isNotesDirty = canWrite && !isSuspended && notes !== person.notes;

  useUnsavedChangesWarning(
    isContactDirty || isContactPrefsDirty || isFieldsDirty || isNotesDirty,
  );

  async function refreshProfile() {
    const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      person: StaffPersonProjection;
      referral_url: string | null;
      tags: ProfileTagItem[];
      external_ids: ProfileExternalIdItem[];
      reliability: SupporterReliabilitySummary;
      contactability: ProfileContactability;
      engagement: SupporterEngagementSummary;
      rsvps: ProfileRsvpItem[];
      rsvps_pagination: OffsetPagination;
      activities: ProfileActivityItem[];
      activities_pagination: OffsetPagination;
    };
    setPerson(data.person);
    setFirstName(data.person.first_name);
    setLastName(data.person.last_name);
    setPhone(data.person.phone ?? "");
    setNotes(data.person.notes);
    setWardPrecinct(data.person.ward_precinct ?? "");
    setPreferredLanguage(data.person.preferred_language ?? "");
    setSkillsText((data.person.skills ?? []).join(", "));
    setAvailabilityText((data.person.availability ?? []).join(", "));
    setInterestsText((data.person.interests ?? []).join(", "));
    setOwnerPersonId(data.person.owner_person_id ?? "");
    setNextActionAt(data.person.next_action_at ?? "");
    setPipelineStage(data.person.pipeline_stage ?? "prospect");
    setReferralUrl(data.referral_url);
    setAssignedTagIds(data.tags.map((t) => t.id));
    setExternalIds(data.external_ids);
    const nextExtDrafts: Record<string, string> = {};
    for (const e of data.external_ids) nextExtDrafts[e.system] = e.external_id;
    setExtDrafts(nextExtDrafts);
    setReliability(data.reliability);
    setContactability(data.contactability);
    setDoNotCall(data.contactability.do_not_call);
    setDoNotContact(data.contactability.do_not_contact);
    setBadEmail(data.contactability.bad_email);
    setBadPhone(data.contactability.bad_phone);
    setPreferredContactMethod(
      data.contactability.preferred_contact_method ?? "",
    );
    setEngagement(data.engagement);
    setRsvps(data.rsvps);
    setRsvpsPage(data.rsvps_pagination);
    setActivities(data.activities);
    setActivitiesPage(data.activities_pagination);
  }

  async function saveContactInfo(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          phone: phone.trim() || null,
          notes: person.notes,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to save contact info.");
        return;
      }
      setEditingContact(false);
      setFeedback("Contact info saved.");
      await refreshProfile();
    } catch {
      setError("Network error while saving contact info.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveNotes() {
    if (!canWrite || isSuspended) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: person.first_name,
          last_name: person.last_name,
          phone: person.phone,
          notes,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to save notes.");
        return;
      }
      setFeedback("Internal staff notes saved.");
      await refreshProfile();
    } catch {
      setError("Network error while saving notes.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveStructuredFields(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: person.first_name,
          last_name: person.last_name,
          phone: person.phone,
          notes: person.notes,
          ward_precinct: wardPrecinct.trim() || null,
          preferred_language: preferredLanguage.trim() || null,
          skills: parseCommaList(skillsText),
          availability: parseCommaList(availabilityText),
          interests: parseCommaList(interestsText),
          owner_person_id: ownerPersonId || null,
          next_action_at: nextActionAt || null,
          pipeline_stage: pipelineStage,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to save supporter fields.");
        return;
      }
      setFeedback("Profile fields and ownership updated.");
      await refreshProfile();
    } catch {
      setError("Network error while saving fields.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveContactability(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: person.first_name,
          last_name: person.last_name,
          phone: person.phone,
          notes: person.notes,
          do_not_call: doNotCall,
          do_not_contact: doNotContact,
          bad_email: badEmail,
          bad_phone: badPhone,
          preferred_contact_method: preferredContactMethod || null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update contactability.");
        return;
      }
      setFeedback("Contact preferences updated.");
      await refreshProfile();
    } catch {
      setError("Network error while updating contactability.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleToggleTag(tagId: string) {
    if (!canWrite) return;
    const nextIds = assignedTagIds.includes(tagId)
      ? assignedTagIds.filter((id) => id !== tagId)
      : [...assignedTagIds, tagId];
    setTagsBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}/tags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag_ids: nextIds }),
      });
      const data = (await res.json()) as {
        error?: string;
        tag_ids?: string[];
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to update tags.");
        return;
      }
      setAssignedTagIds(data.tag_ids ?? nextIds);
      setFeedback("Tags updated.");
    } catch {
      setError("Network error while updating tags.");
    } finally {
      setTagsBusy(false);
    }
  }

  async function handleSaveExternalId(system: string) {
    if (!canWrite) return;
    const value = (extDrafts[system] ?? "").trim();
    if (!value) return;
    setExtBusySystem(system);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/external-ids`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ system, external_id: value }),
        },
      );
      const data = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        setError(
          data.code === "external_id_conflict"
            ? "This external ID is already assigned in this organization."
            : (data.error ?? "Failed to save external ID."),
        );
        return;
      }
      setFeedback(`${EXTERNAL_SYSTEM_LABELS[system] ?? system} saved.`);
      await refreshProfile();
    } catch {
      setError("Network error while saving external ID.");
    } finally {
      setExtBusySystem(null);
    }
  }

  async function handleDeleteExternalId(system: string) {
    if (!canWrite) return;
    setExtBusySystem(system);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/external-ids?system=${encodeURIComponent(system)}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to remove external ID.");
        return;
      }
      setFeedback(`${EXTERNAL_SYSTEM_LABELS[system] ?? system} removed.`);
      await refreshProfile();
    } catch {
      setError("Network error while removing external ID.");
    } finally {
      setExtBusySystem(null);
    }
  }

  async function handleCopyReferralLink() {
    setReferralBusy(true);
    setError(null);
    setFeedback(null);
    try {
      let url = referralUrl;
      if (!url && canWrite) {
        const res = await fetch(
          `/api/orgs/${orgSlug}/people/${person.id}/referral-link`,
          { method: "POST" },
        );
        const data = (await res.json()) as {
          error?: string;
          referral_url?: string;
        };
        if (!res.ok || !data.referral_url) {
          setError(data.error ?? "Failed to generate referral link.");
          return;
        }
        url = data.referral_url;
        setReferralUrl(url);
      }
      if (!url) return;
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      setFeedback("Referral link copied to clipboard.");
    } catch {
      setError("Unable to copy referral link automatically.");
    } finally {
      setReferralBusy(false);
    }
  }

  async function handleRotateReferralLink() {
    if (!canClearDnc) return;
    setReferralBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/referral-link`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rotate: true }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        referral_url?: string;
      };
      if (!res.ok || !data.referral_url) {
        setError(data.error ?? "Failed to rotate referral link.");
        return;
      }
      setReferralUrl(data.referral_url);
      setFeedback("Referral link rotated.");
    } catch {
      setError("Network error while rotating referral link.");
    } finally {
      setReferralBusy(false);
    }
  }

  async function handleRevokeReferralLink() {
    if (!canClearDnc) return;
    setReferralBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/referral-link`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to revoke referral link.");
        return;
      }
      setReferralUrl(null);
      setFeedback("Referral link revoked.");
    } catch {
      setError("Network error while revoking referral link.");
    } finally {
      setReferralBusy(false);
    }
  }

  async function handleLogTouchWithFollowUp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite || isSuspended) return;
    setTouchBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        title: touchTitle.trim() || "Outreach touch",
        notes: touchNotes.trim(),
        occurred_on: orgToday,
        clear_follow_up: touchClearFollowUp,
      };
      if (!touchClearFollowUp && touchFollowUpDate) {
        payload.next_follow_up_at = new Date(
          `${touchFollowUpDate}T12:00:00Z`,
        ).toISOString();
      }
      if (!touchClearFollowUp && touchFollowUpNote.trim()) {
        payload.next_follow_up_note = touchFollowUpNote.trim();
      }
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/touch`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not log outreach touch.");
        return;
      }
      setPerson((prev) => ({
        ...prev,
        next_follow_up_at: touchClearFollowUp
          ? null
          : touchFollowUpDate
            ? new Date(`${touchFollowUpDate}T12:00:00Z`).toISOString()
            : prev.next_follow_up_at,
        next_follow_up_note: touchClearFollowUp
          ? null
          : touchFollowUpNote.trim() || prev.next_follow_up_note,
      }));
      setTouchTitle("Check-in call");
      setTouchNotes("");
      setTouchFollowUpDate("");
      setTouchFollowUpNote("");
      setTouchClearFollowUp(false);
      setShowTouchForm(false);
      setFeedback("Outreach touch logged and follow-up updated.");
      await refreshProfile();
    } catch {
      setError("Network error while logging outreach touch.");
    } finally {
      setTouchBusy(false);
    }
  }

  async function handleCopyPersonalText() {
    const first = person.first_name || "there";
    const text = `Hi ${first} — thanks so much for supporting the campaign! Do you have a few minutes this week to connect about upcoming volunteer shifts?`;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("Personal check-in text copied to clipboard.");
    } catch {
      setError("Could not copy automatically. Try again.");
    }
  }

  async function handleMarkContactedToday() {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activity_type: "outreach_touch",
            status: "completed",
            occurred_on: orgToday,
            title: "Outreach touch",
            notes: "",
            amount_cents: null,
            visibility: "staff_only",
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to record outreach touch.");
        return;
      }
      setFeedback("Marked contacted today.");
      await refreshProfile();
    } catch {
      setError("Network error while logging outreach touch.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleLogActivity(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);

    let amountCents: number | null = null;
    if (actType === "donation_pledge") {
      const numeric = Number.parseFloat(actAmountDollars);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setError("Enter a valid positive pledge amount in dollars.");
        setBusyActivity(false);
        return;
      }
      amountCents = Math.round(numeric * 100);
    }

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activity_type: actType,
            status: actStatus,
            occurred_on: actDate,
            fulfilled_on:
              actType === "donation_pledge" && actStatus === "completed"
                ? actFulfilledOn || null
                : null,
            title: actTitle,
            notes: actNotes,
            amount_cents: amountCents,
            visibility: actVisibility,
            due_at:
              actStatus === "planned" && actDueAt
                ? `${actDueAt}T12:00:00Z`
                : null,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to log activity.");
        return;
      }
      setActTitle("");
      setActAmountDollars("");
      setActNotes("");
      setActVisibility("staff_only");
      setActStatus("completed");
      setActDate(orgToday);
      setActDueAt("");
      setActFulfilledOn(orgToday);
      setFeedback("Activity logged.");
      await refreshProfile();
    } catch {
      setError("Network error while logging activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  function startEditActivity(act: ProfileActivityItem) {
    setEditingActivityId(act.id);
    setEditActStatus(act.status as "completed" | "planned" | "cancelled");
    setEditActDate(act.occurred_on);
    setEditActFulfilledOn(act.fulfilled_on ?? orgToday);
    setEditActTitle(act.title);
    setEditActAmountDollars(
      act.amount_cents !== null ? (act.amount_cents / 100).toFixed(2) : "",
    );
    setEditActVisibility(
      act.visibility as "staff_only" | "supporter_visible",
    );
    setEditActNotes(act.notes);
  }

  async function saveEditedActivity(act: ProfileActivityItem) {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);

    let amountCents: number | null = null;
    if (act.activity_type === "donation_pledge") {
      const numeric = Number.parseFloat(editActAmountDollars);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setError("Enter a valid positive pledge amount in dollars.");
        setBusyActivity(false);
        return;
      }
      amountCents = Math.round(numeric * 100);
    }

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities/${act.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: editActStatus,
            occurred_on: editActDate,
            fulfilled_on:
              act.activity_type === "donation_pledge" &&
              editActStatus === "completed"
                ? editActFulfilledOn || null
                : null,
            title: editActTitle,
            notes: editActNotes,
            amount_cents: amountCents,
            visibility: editActVisibility,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update activity.");
        return;
      }
      setEditingActivityId(null);
      setFeedback("Activity updated.");
      await refreshProfile();
    } catch {
      setError("Network error while updating activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleDeleteActivity(activityId: string) {
    if (!canWrite) return;
    setBusyActivity(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people/${person.id}/activities/${activityId}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete activity.");
        return;
      }
      setFeedback("Activity deleted.");
      await refreshProfile();
    } catch {
      setError("Network error while deleting activity.");
    } finally {
      setBusyActivity(false);
    }
  }

  async function handleLoadOlder(kind: "activities" | "rsvps") {
    setLoadingMore(true);
    setError(null);
    try {
      const offset =
        kind === "activities"
          ? activitiesPage.offset + activitiesPage.limit
          : rsvpsPage.offset + rsvpsPage.limit;
      const qs =
        kind === "activities"
          ? `activities_offset=${offset}`
          : `rsvps_offset=${offset}`;
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}?${qs}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setError("Failed to load older timeline records.");
        return;
      }
      const data = (await res.json()) as {
        rsvps: ProfileRsvpItem[];
        rsvps_pagination: OffsetPagination;
        activities: ProfileActivityItem[];
        activities_pagination: OffsetPagination;
      };
      if (kind === "activities") {
        setActivities((prev) => [...prev, ...data.activities]);
        setActivitiesPage(data.activities_pagination);
      } else {
        setRsvps((prev) => [...prev, ...data.rsvps]);
        setRsvpsPage(data.rsvps_pagination);
      }
    } catch {
      setError("Network error while loading older records.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleDeletePerson() {
    if (!canDelete) return;
    setSavingProfile(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/${person.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setError(data.error ?? "Failed to delete supporter.");
        return;
      }
      router.replace(`/app/${orgSlug}/people`);
      router.refresh();
    } catch {
      setError("Network error while deleting supporter.");
    } finally {
      setSavingProfile(false);
    }
  }

  const timelineItems = useMemo(() => {
    const items: Array<
      | {
          kind: "activity";
          sortKey: string;
          id: string;
          activity: ProfileActivityItem;
        }
      | { kind: "rsvp"; sortKey: string; id: string; rsvp: ProfileRsvpItem }
    > = [
      ...activities.map((activity) => ({
        kind: "activity" as const,
        sortKey: `${activity.occurred_on}T23:59:59Z|${activity.created_at}`,
        id: `a:${activity.id}`,
        activity,
      })),
      ...rsvps.map((rsvp) => ({
        kind: "rsvp" as const,
        sortKey: `${rsvp.shift.starts_at}|${rsvp.created_at}`,
        id: `r:${rsvp.id}`,
        rsvp,
      })),
    ];
    return items.sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1));
  }, [activities, rsvps]);

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={`/app/${orgSlug}/people`}
          className="text-sm font-semibold text-[var(--brand-primary)] hover:underline"
        >
          ← Back to People
        </Link>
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

      {/* Contact Header & Reliability Strip */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
                {person.first_name} {person.last_name}
              </h1>
              <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2.5 py-0.5 text-[10px] font-bold text-[var(--brand-muted)] uppercase">
                {formatPipelineStageLabel(effectivePipelineStage)}
              </span>
              {reliability.is_repeat_volunteer ? (
                <span className="inline-flex rounded-full border border-[var(--brand-primary)]/35 bg-[var(--brand-surface)] px-2.5 py-0.5 text-[10px] font-bold text-[var(--brand-primary-hover)] uppercase">
                  Repeat Volunteer
                </span>
              ) : null}
              {portalActivated ? (
                <span className="inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-900 uppercase">
                  Portal Activated
                </span>
              ) : null}
              {engagement.is_lapsed ? (
                <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-950 uppercase">
                  Needs Follow-Up
                </span>
              ) : null}
              {contactability.is_email_suppressed ? (
                <span className="inline-flex rounded-full border border-red-300 bg-red-100 px-2.5 py-0.5 text-[10px] font-bold text-red-900 uppercase">
                  Email Suppressed
                </span>
              ) : null}
              {contactability.do_not_contact ? (
                <span className="inline-flex rounded-full border border-red-300 bg-red-100 px-2.5 py-0.5 text-[10px] font-bold text-red-900 uppercase">
                  Do Not Contact
                </span>
              ) : null}
              {person.reminders_opt_out ? (
                <span className="inline-flex rounded-full border border-neutral-300 bg-neutral-100 px-2.5 py-0.5 text-[10px] font-bold text-neutral-700 uppercase">
                  No reminder emails
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              {person.email}
              {person.phone ? ` · ${person.phone}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyPersonalText()}
              className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Copy personal text
            </button>
            <a
              href={`mailto:${encodeURIComponent(person.email)}?subject=${encodeURIComponent("Checking in from the campaign")}`}
              className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Open in Mail
            </a>
            {canWrite ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowTouchForm((v) => !v)}
                  className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] px-3.5 text-xs font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-border)]/40"
                >
                  {showTouchForm ? "Close Touch Form" : "Log Touch + Follow-Up"}
                </button>
                <button
                  type="button"
                  disabled={busyActivity}
                  onClick={handleMarkContactedToday}
                  className="inline-flex min-h-[40px] items-center rounded-xl bg-[var(--brand-accent)] px-4 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
                >
                  Mark Contacted Today
                </button>
                <button
                  type="button"
                  onClick={() => setEditingContact((v) => !v)}
                  className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {editingContact ? "Cancel Edit" : "Edit Contact"}
                </button>
              </>
            ) : null}
            {canDelete ? (
              confirmDeletePerson ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={handleDeletePerson}
                    className="min-h-[40px] rounded-xl bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-800"
                  >
                    Delete Supporter
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePerson(false)}
                    className="min-h-[40px] rounded-xl border border-[var(--brand-border)] px-3 text-xs font-medium text-[var(--brand-ink)]"
                  >
                    Keep Supporter
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeletePerson(true)}
                  className="min-h-[40px] rounded-xl border border-red-200 bg-red-50 px-3.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                >
                  Delete
                </button>
              )
            ) : null}
          </div>
        </div>

        {/* Reliability Strip */}
        <dl className="mt-5 grid gap-3 sm:grid-cols-4 lg:grid-cols-7">
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Attended
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {reliability.attended_count}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              No-Show
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {reliability.no_show_count}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Show Rate
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {showRateDisplay ? showRateDisplay.value : "—"}
            </dd>
            <p className="text-[10px] text-[var(--brand-muted)]">
              {showRateDisplay ? showRateDisplay.detail : "No completed shifts yet"}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Last Attended
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {reliability.last_attended_on ?? "Never"}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Last Contacted
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {engagement.last_contacted_on ?? "Never"}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Last Engaged
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {engagement.last_engaged_on}
            </dd>
          </div>
          <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2.5">
            <dt className="text-[11px] font-medium text-[var(--brand-muted)]">
              Engagement
            </dt>
            <dd className="mt-0.5 text-sm font-bold text-[var(--brand-ink)]">
              {contactability.do_not_contact
                ? "Do not contact"
                : engagement.has_upcoming_confirmed_rsvp
                  ? "Upcoming shift"
                  : engagement.is_lapsed
                    ? "Needs follow-up"
                    : reliability.attended_count > 0 || activities.length > 0
                      ? "Engaged"
                      : "New"}
            </dd>
          </div>
        </dl>

        {person.next_follow_up_at ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-950">
            <div>
              <span className="font-semibold">Next follow-up:</span>{" "}
              {new Date(person.next_follow_up_at).toLocaleDateString()}
              {person.next_follow_up_note ? ` — ${person.next_follow_up_note}` : ""}
            </div>
          </div>
        ) : null}

        {showTouchForm && canWrite ? (
          <form
            onSubmit={handleLogTouchWithFollowUp}
            className="mt-4 grid gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              <p className="text-xs font-bold tracking-wide text-[var(--brand-ink)] uppercase">
                Log Outreach Touch &amp; Set Next Follow-Up
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Summary
              </label>
              <input
                required
                maxLength={120}
                value={touchTitle}
                onChange={(e) => setTouchTitle(e.target.value)}
                placeholder="Check-in call"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Next Follow-Up Date (optional)
              </label>
              <input
                type="date"
                disabled={touchClearFollowUp}
                value={touchFollowUpDate}
                onChange={(e) => setTouchFollowUpDate(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm disabled:bg-neutral-100"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Outreach Notes (optional)
              </label>
              <textarea
                rows={2}
                maxLength={2000}
                value={touchNotes}
                onChange={(e) => setTouchNotes(e.target.value)}
                placeholder="What did you talk about?"
                className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Follow-Up Note (optional)
              </label>
              <input
                maxLength={300}
                disabled={touchClearFollowUp}
                value={touchFollowUpNote}
                onChange={(e) => setTouchFollowUpNote(e.target.value)}
                placeholder="Ask about hosting Saturday canvass"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm disabled:bg-neutral-100"
              />
            </div>
            <div className="flex items-end justify-between gap-2 pb-1">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--brand-ink)]">
                <input
                  type="checkbox"
                  checked={touchClearFollowUp}
                  onChange={(e) => setTouchClearFollowUp(e.target.checked)}
                />
                Clear scheduled follow-up
              </label>
              <button
                type="submit"
                disabled={touchBusy}
                className="min-h-[40px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {touchBusy ? "Saving..." : "Save Touch"}
              </button>
            </div>
          </form>
        ) : null}

        {editingContact && canWrite ? (
          <form
            onSubmit={saveContactInfo}
            className="mt-5 grid gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:grid-cols-3"
          >
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                First Name
              </label>
              <input
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Last Name
              </label>
              <input
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Phone (optional, e.g. +12025550123)
              </label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+12025550123"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
              />
            </div>
            <div className="sm:col-span-3 flex flex-wrap items-center justify-end gap-3">
              {isContactDirty ? (
                <span className="text-xs font-semibold text-amber-900">
                  Unsaved contact changes
                </span>
              ) : (
                <span className="text-xs text-[var(--brand-muted)]">Saved</span>
              )}
              <button
                type="submit"
                disabled={savingProfile || !isContactDirty}
                className="min-h-[40px] rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save Contact Info"}
              </button>
            </div>
          </form>
        ) : null}
      </section>

      {/* Contactability & Referral Link */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Contact Preferences
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                  contactability.is_contactable_email
                    ? "bg-emerald-50 text-emerald-900"
                    : "bg-red-50 text-red-900"
                }`}
              >
                {contactability.is_contactable_email
                  ? "Email OK"
                  : "Email Blocked"}
              </span>
              {(() => {
                const noPhoneOnly =
                  !phone.trim() &&
                  !contactability.do_not_call &&
                  !contactability.do_not_contact &&
                  !contactability.bad_phone;
                return (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                      contactability.is_contactable_phone
                        ? "bg-emerald-50 text-emerald-900"
                        : noPhoneOnly
                          ? "bg-neutral-100 text-neutral-700"
                          : "bg-red-50 text-red-900"
                    }`}
                  >
                    {contactability.is_contactable_phone
                      ? "Phone OK"
                      : noPhoneOnly
                        ? "No phone on file"
                        : "Phone Blocked"}
                  </span>
                );
              })()}
            </div>
          </div>
          {contactability.is_email_suppressed ? (
            <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
              <strong>Email Suppressed:</strong> This address bounced or
              complained and is blocked by the global suppression list.
            </p>
          ) : null}
          {!canClearDnc &&
          (contactability.do_not_call || contactability.do_not_contact) ? (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              An admin is required to clear Do Not Contact flags.
            </p>
          ) : null}
          <form onSubmit={saveContactability} className="mt-3 space-y-2.5 text-sm">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--brand-ink)]">
                <input
                  type="checkbox"
                  checked={doNotCall}
                  disabled={
                    !canWrite ||
                    (contactability.do_not_call && !canClearDnc)
                  }
                  onChange={(e) => setDoNotCall(e.target.checked)}
                  className="h-4 w-4 accent-red-700"
                />
                Do Not Call
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--brand-ink)]">
                <input
                  type="checkbox"
                  checked={doNotContact}
                  disabled={
                    !canWrite ||
                    (contactability.do_not_contact && !canClearDnc)
                  }
                  onChange={(e) => setDoNotContact(e.target.checked)}
                  className="h-4 w-4 accent-red-700"
                />
                Do Not Contact (All)
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--brand-ink)]">
                <input
                  type="checkbox"
                  checked={badEmail}
                  disabled={!canWrite}
                  onChange={(e) => setBadEmail(e.target.checked)}
                  className="h-4 w-4 accent-amber-700"
                />
                Bad Email
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--brand-ink)]">
                <input
                  type="checkbox"
                  checked={badPhone}
                  disabled={!canWrite}
                  onChange={(e) => setBadPhone(e.target.checked)}
                  className="h-4 w-4 accent-amber-700"
                />
                Bad Phone
              </label>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Preferred Contact Method
              </label>
              <select
                value={preferredContactMethod}
                disabled={!canWrite}
                onChange={(e) => setPreferredContactMethod(e.target.value)}
                className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs disabled:bg-neutral-100"
              >
                <option value="">Not specified</option>
                <option value="email">Email</option>
                <option value="phone">Phone</option>
                <option value="sms">SMS</option>
                <option value="any">Any</option>
              </select>
            </div>
            {canWrite ? (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={savingProfile || !isContactPrefsDirty}
                  className="min-h-[38px] rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                >
                  Save Contact Preferences
                </button>
                <span className="text-xs text-[var(--brand-muted)]">
                  {isContactPrefsDirty ? "Unsaved changes" : "Saved"}
                </span>
              </div>
            ) : null}
          </form>
        </section>

        <section className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div>
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Referral Link
            </h2>
            <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
              Share to attribute new volunteer signups to this supporter.
            </p>
            {referralUrl ? (
              <p className="mt-2 truncate rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-2 font-mono text-xs text-[var(--brand-ink)]">
                {referralUrl}
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={referralBusy || (!referralUrl && !canWrite)}
                onClick={() => void handleCopyReferralLink()}
                className="min-h-[38px] rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {referralBusy ? "Working..." : "Copy Referral Link"}
              </button>
              {canClearDnc ? (
                <>
                  <InlineConfirmButton
                    label="Rotate Link"
                    confirmLabel="Rotate link — previously shared links stop working"
                    abortLabel="Keep Current Link"
                    busyLabel="Rotating..."
                    variant="warning"
                    busy={referralBusy}
                    onConfirm={() => handleRotateReferralLink()}
                  />
                  {referralUrl ? (
                    <InlineConfirmButton
                      label="Revoke Link"
                      confirmLabel="Revoke link — previously shared links stop working"
                      abortLabel="Keep Link"
                      busyLabel="Revoking..."
                      busy={referralBusy}
                      onConfirm={() => handleRevokeReferralLink()}
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* Tags, Structured Fields, Ownership/Pipeline & Attribution */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-base font-bold text-[var(--brand-ink)]">
          Tags, Fields, Ownership &amp; Attribution
        </h2>

        {/* Tags */}
        <div className="mt-3">
          <p className="text-xs font-semibold text-[var(--brand-ink)]">Tags</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {orgTags.length === 0 ? (
              <span className="text-xs text-[var(--brand-muted)]">
                No tags created yet. Manage tags in People Directory.
              </span>
            ) : (
              orgTags.map((tag) => {
                const active = assignedTagIds.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    disabled={!canWrite || tagsBusy}
                    onClick={() => void handleToggleTag(tag.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-60 ${
                      active
                        ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                        : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: active ? "#FFFFFF" : tag.color,
                      }}
                    />
                    {tag.name}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Structured fields & ownership */}
        <form
          onSubmit={saveStructuredFields}
          className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Pipeline Stage
            </label>
            <select
              value={pipelineStage}
              disabled={!canWrite}
              onChange={(e) => setPipelineStage(e.target.value)}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs disabled:bg-neutral-100"
            >
              <option value="prospect">Prospect</option>
              <option value="active">Active</option>
              <option value="leader">Leader</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Owner (Staff)
            </label>
            <select
              value={ownerPersonId}
              disabled={!canWrite}
              onChange={(e) => setOwnerPersonId(e.target.value)}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs disabled:bg-neutral-100"
            >
              <option value="">Unassigned</option>
              {staffOwners.map((o) => (
                <option key={o.person_id} value={o.person_id}>
                  {o.first_name} {o.last_name} ({o.role})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Next Action Date
            </label>
            <input
              type="date"
              value={nextActionAt}
              disabled={!canWrite}
              onChange={(e) => setNextActionAt(e.target.value)}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Ward / Precinct
            </label>
            <input
              maxLength={64}
              value={wardPrecinct}
              disabled={!canWrite}
              onChange={(e) => setWardPrecinct(e.target.value)}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Preferred Language
            </label>
            <input
              maxLength={32}
              value={preferredLanguage}
              disabled={!canWrite}
              onChange={(e) => setPreferredLanguage(e.target.value)}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Skills (comma-separated)
            </label>
            <input
              value={skillsText}
              disabled={!canWrite}
              onChange={(e) => setSkillsText(e.target.value)}
              placeholder="spanish, driving"
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Availability (comma-separated)
            </label>
            <input
              value={availabilityText}
              disabled={!canWrite}
              onChange={(e) => setAvailabilityText(e.target.value)}
              placeholder="weekends, evenings"
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--brand-ink)]">
              Interests (comma-separated)
            </label>
            <input
              value={interestsText}
              disabled={!canWrite}
              onChange={(e) => setInterestsText(e.target.value)}
              placeholder="housing, schools"
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
            />
          </div>
          {canWrite ? (
            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-end gap-3">
              <span className="text-xs text-[var(--brand-muted)]">
                {isFieldsDirty ? "Unsaved changes" : "Saved"}
              </span>
              <button
                type="submit"
                disabled={savingProfile || !isFieldsDirty}
                className="min-h-[38px] rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                Save Fields &amp; Ownership
              </button>
            </div>
          ) : null}
        </form>

        {/* Read-only First-Touch Attribution */}
        <dl className="mt-4 grid gap-2 border-t border-[var(--brand-border)] pt-4 text-xs sm:grid-cols-5">
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">Source</dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              {person.source_code ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">UTM Source</dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              {person.utm_source ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">UTM Medium</dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              {person.utm_medium ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">
              UTM Campaign
            </dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              {person.utm_campaign ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">
              Referred By
            </dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              {referrer ? (
                <Link
                  href={`/app/${orgSlug}/people/${referrer.id}`}
                  className="text-[var(--brand-primary)] hover:underline"
                >
                  {referrer.first_name} {referrer.last_name}
                </Link>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--brand-muted)]">
              Recruited
            </dt>
            <dd className="font-semibold text-[var(--brand-ink)]">
              <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2.5 py-0.5 text-xs font-bold text-[var(--brand-primary)]">
                Recruited ({recruitedCount})
              </span>
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Internal Staff Notes */}
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            Internal Staff Notes
          </h2>
          <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
            Visible only to staff. Never shown in the supporter portal.
          </p>
          <textarea
            rows={5}
            maxLength={4000}
            disabled={!canWrite || isSuspended}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Add context from conversations, availability, or neighborhood ties..."
            className="mt-3 w-full rounded-xl border border-[var(--brand-border)] px-3.5 py-2.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
          />
          {canWrite ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--brand-muted)]">
                {notes.length}/4000 · {isNotesDirty ? "Unsaved changes" : "Saved"}
              </span>
              <button
                type="button"
                disabled={savingProfile || !isNotesDirty}
                onClick={() => void saveNotes()}
                className="min-h-[38px] rounded-xl bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save Notes"}
              </button>
            </div>
          ) : null}
        </section>

        {/* Log Activity */}
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-[var(--brand-ink)]">
            + Log Activity
          </h2>

          {needsFinancialMfaStepUp ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
              <span>
                Verify 2FA to view or log <strong>donation pledges</strong>.
              </span>
              <Link
                href={mfaStepUpHref}
                className="rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
              >
                Verify 2FA
              </Link>
            </div>
          ) : null}

          {canWrite ? (
            <form onSubmit={handleLogActivity} className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Type
                  </label>
                  <select
                    value={actType}
                    onChange={(e) => setActType(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="outreach_touch">Outreach Touch</option>
                    <option value="yard_sign">Yard Sign</option>
                    <option value="house_party">House Party</option>
                    <option value="endorsement">Endorsement</option>
                    <option value="custom">Custom</option>
                    {canAccessFinancials ? (
                      <option value="donation_pledge">Donation Pledge</option>
                    ) : null}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Status
                  </label>
                  <select
                    value={actStatus}
                    onChange={(e) =>
                      setActStatus(
                        e.target.value as "completed" | "planned" | "cancelled",
                      )
                    }
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="completed">
                      {actType === "donation_pledge" ? "Fulfilled" : "Completed"}
                    </option>
                    <option value="planned">
                      {actType === "donation_pledge" ? "Pledged" : "Planned"}
                    </option>
                    <option value="cancelled">Canceled</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    {actType === "donation_pledge" ? "Pledge Date" : "Date"}
                  </label>
                  <input
                    type="date"
                    required
                    value={actDate}
                    onChange={(e) => setActDate(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-sm"
                  />
                </div>
                {actStatus === "planned" ? (
                  <div>
                    <label
                      htmlFor="act-due-at"
                      className="block text-xs font-semibold text-[var(--brand-ink)]"
                    >
                      Due Date (optional)
                    </label>
                    <input
                      id="act-due-at"
                      type="date"
                      value={actDueAt}
                      onChange={(e) => setActDueAt(e.target.value)}
                      className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-sm"
                    />
                  </div>
                ) : null}
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Visibility
                  </label>
                  <select
                    value={actVisibility}
                    onChange={(e) =>
                      setActVisibility(
                        e.target.value as "staff_only" | "supporter_visible",
                      )
                    }
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                  >
                    <option value="staff_only">Staff Only</option>
                    <option value="supporter_visible">Supporter Visible</option>
                  </select>
                </div>
              </div>

              {actType === "donation_pledge" &&
              actStatus === "completed" &&
              canAccessFinancials ? (
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Fulfilled On
                  </label>
                  <input
                    type="date"
                    value={actFulfilledOn}
                    max={orgToday}
                    onChange={(e) => setActFulfilledOn(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-2.5 text-sm"
                  />
                </div>
              ) : null}

              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Title
                </label>
                <input
                  required
                  maxLength={160}
                  value={actTitle}
                  onChange={(e) => setActTitle(e.target.value)}
                  placeholder="e.g. Delivered yard sign to porch"
                  className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                />
              </div>

              {actType === "donation_pledge" && canAccessFinancials ? (
                <div>
                  <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                    Pledge Amount ($)
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={actAmountDollars}
                    onChange={(e) => setActAmountDollars(e.target.value)}
                    placeholder="250.00"
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] px-3 text-sm"
                  />
                </div>
              ) : null}

              <div>
                <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                  Activity Notes (staff only)
                </label>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={actNotes}
                  onChange={(e) => setActNotes(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busyActivity}
                className="min-h-[42px] w-full rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
              >
                {busyActivity ? "Logging..." : "Log Activity"}
              </button>
            </form>
          ) : (
            <p className="mt-3 text-sm text-[var(--brand-muted)]">
              Activity logging is disabled in read-only mode.
            </p>
          )}
        </section>
      </div>

      {/* Unified Timeline */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[var(--brand-ink)]">
            Unified Timeline
          </h2>
          <p className="text-xs text-[var(--brand-muted)]">
            {activitiesPage.total_count} activities · {rsvpsPage.total_count}{" "}
            shift RSVPs
          </p>
        </div>

        {timelineItems.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-8 text-center text-sm text-[var(--brand-muted)]">
            No shifts or activities recorded yet.
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {timelineItems.map((item) => {
              if (item.kind === "rsvp") {
                const { rsvp } = item;
                return (
                  <li key={item.id} className="py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-primary)] uppercase">
                            Shift RSVP
                          </span>
                          <span className="text-sm font-semibold text-[var(--brand-ink)]">
                            {rsvp.event.title}
                          </span>
                          <span className="rounded-full bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--brand-muted)] uppercase">
                            {formatRsvpStatusLabel(rsvp.status)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--brand-muted)]">
                          {formatShiftTimeRange(
                            rsvp.shift.starts_at,
                            rsvp.shift.ends_at,
                            orgTimezone,
                          )}
                        </p>
                      </div>
                      <Link
                        href={`/app/${orgSlug}/events/${rsvp.event_id}`}
                        className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                      >
                        View Event →
                      </Link>
                    </div>
                  </li>
                );
              }

              const { activity: act } = item;
              const isEditing = editingActivityId === act.id;
              const pledgeLapsed = isPledgeLapsed(act, orgToday);
              return (
                <li key={item.id} className="py-4">
                  {isEditing ? (
                    <div className="space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                      <p className="text-xs font-bold text-[var(--brand-ink)]">
                        Editing{" "}
                        {ACTIVITY_LABELS[act.activity_type] ?? act.activity_type}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <input
                          type="date"
                          value={editActDate}
                          onChange={(e) => setEditActDate(e.target.value)}
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        />
                        <select
                          value={editActStatus}
                          onChange={(e) =>
                            setEditActStatus(
                              e.target.value as
                                | "completed"
                                | "planned"
                                | "cancelled",
                            )
                          }
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        >
                          <option value="completed">
                            {act.activity_type === "donation_pledge"
                              ? "Fulfilled"
                              : "Completed"}
                          </option>
                          <option value="planned">
                            {act.activity_type === "donation_pledge"
                              ? "Pledged"
                              : "Planned"}
                          </option>
                          <option value="cancelled">Canceled</option>
                        </select>
                        <select
                          value={editActVisibility}
                          onChange={(e) =>
                            setEditActVisibility(
                              e.target.value as
                                | "staff_only"
                                | "supporter_visible",
                            )
                          }
                          className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                        >
                          <option value="staff_only">Staff Only</option>
                          <option value="supporter_visible">
                            Supporter Visible
                          </option>
                        </select>
                      </div>
                      {act.activity_type === "donation_pledge" &&
                      editActStatus === "completed" ? (
                        <div>
                          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                            Fulfilled On
                          </label>
                          <input
                            type="date"
                            max={orgToday}
                            value={editActFulfilledOn}
                            onChange={(e) =>
                              setEditActFulfilledOn(e.target.value)
                            }
                            className="mt-1 min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-sm"
                          />
                        </div>
                      ) : null}
                      <input
                        value={editActTitle}
                        onChange={(e) => setEditActTitle(e.target.value)}
                        maxLength={160}
                        className="min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                      />
                      {act.activity_type === "donation_pledge" ? (
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={editActAmountDollars}
                          onChange={(e) =>
                            setEditActAmountDollars(e.target.value)
                          }
                          className="min-h-[38px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm"
                        />
                      ) : null}
                      <textarea
                        rows={2}
                        maxLength={2000}
                        value={editActNotes}
                        onChange={(e) => setEditActNotes(e.target.value)}
                        className="w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyActivity}
                          onClick={() => void saveEditedActivity(act)}
                          className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white"
                        >
                          Save Activity
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingActivityId(null)}
                          className="min-h-[36px] rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-medium"
                        >
                          Discard Changes
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--brand-ink)] uppercase">
                            {ACTIVITY_LABELS[act.activity_type] ??
                              act.activity_type}
                          </span>
                          <span className="text-sm font-semibold text-[var(--brand-ink)]">
                            {act.title}
                          </span>
                          {act.amount_cents !== null ? (
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900">
                              {formatCurrency(act.amount_cents)}
                            </span>
                          ) : null}
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              act.activity_type === "donation_pledge" &&
                              act.status === "completed"
                                ? "bg-emerald-100 text-emerald-950"
                                : "bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                            }`}
                          >
                            {formatActivityStatusLabel(act)}
                          </span>
                          {pledgeLapsed ? (
                            <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950 uppercase">
                              Lapsed
                            </span>
                          ) : null}
                          <span className="rounded-full border border-[var(--brand-border)] px-2 py-0.5 text-[10px] font-medium text-[var(--brand-muted)]">
                            {act.visibility === "supporter_visible"
                              ? "Supporter Visible"
                              : "Staff Only"}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--brand-muted)]">
                          {act.occurred_on}
                          {act.fulfilled_on
                            ? ` · Fulfilled on ${act.fulfilled_on}`
                            : ""}
                        </p>
                        {act.notes ? (
                          <p className="mt-1.5 text-xs text-[var(--brand-ink)]">
                            {act.notes}
                          </p>
                        ) : null}
                      </div>
                      {canWrite ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEditActivity(act)}
                            className="min-h-[32px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-medium hover:bg-[var(--brand-surface)]"
                          >
                            Edit
                          </button>
                          <InlineConfirmButton
                            label="Delete Activity"
                            confirmLabel="Delete activity — removes from timeline"
                            abortLabel="Keep Activity"
                            busyLabel="Deleting..."
                            busy={busyActivity}
                            onConfirm={() => handleDeleteActivity(act.id)}
                          />
                        </div>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {activitiesPage.has_more || rsvpsPage.has_more ? (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--brand-border)] pt-4">
            {activitiesPage.has_more ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadOlder("activities")}
                className="min-h-[38px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load older activities"}
              </button>
            ) : null}
            {rsvpsPage.has_more ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadOlder("rsvps")}
                className="min-h-[38px] rounded-xl border border-[var(--brand-border)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load older shifts"}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Call History */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              Call History
            </h2>
            <p className="text-xs text-[var(--brand-muted)]">
              Recent relationship calling outcomes for this supporter.
            </p>
          </div>
          {needsFinancialMfaStepUp ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-950">
              Verify 2FA to view Call Time history
            </span>
          ) : null}
        </div>
        {initialCallHistory.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--brand-muted)]">
            No call results recorded yet.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {initialCallHistory.map((call) => (
              <li
                key={call.id}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-[var(--brand-ink)]">
                      {call.disposition.replaceAll("_", " ")}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        call.session_type === "call_time"
                          ? "border-amber-300 bg-amber-50 text-amber-950"
                          : "border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand-primary)]"
                      }`}
                    >
                      {call.session_type === "call_time"
                        ? "Call Time"
                        : "Volunteer Recruitment"}
                    </span>
                    <span className="text-xs text-[var(--brand-muted)]">
                      {call.session_title}
                    </span>
                  </div>
                  <span className="text-xs text-[var(--brand-muted)]">
                    {new Date(call.created_at).toLocaleString()}
                  </span>
                </div>
                {canAccessFinancials && call.pledge_amount_cents !== null ? (
                  <p className="mt-1 text-xs font-semibold text-[var(--brand-accent)]">
                    Pledge snapshot: {formatCurrency(call.pledge_amount_cents)}
                  </p>
                ) : null}
                {call.callback_at ? (
                  <p className="mt-1 text-xs text-[var(--brand-muted)]">
                    Callback requested:{" "}
                    {new Date(call.callback_at).toLocaleString()}
                  </p>
                ) : null}
                {call.notes ? (
                  <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--brand-ink)]">
                    {call.notes}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* External System IDs (secondary integration metadata) */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-base font-bold text-[var(--brand-ink)]">
          External System IDs
        </h2>
        <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
          Optional identifiers linking this supporter to external campaign tools.
        </p>
        {needsFinancialMfaStepUp ? (
          <p className="mt-2 text-xs text-amber-950">
            Verify 2FA to view or edit <strong>ActBlue</strong> and{" "}
            <strong>NGP</strong> IDs.
          </p>
        ) : null}
        <div className="mt-3 space-y-2.5">
          {visibleExternalSystems.map((sys) => {
            const stored = externalIds.find((e) => e.system === sys);
            const draftValue = (extDrafts[sys] ?? "").trim();
            const isExtDirty = draftValue !== (stored?.external_id ?? "");
            return (
              <div
                key={sys}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <label className="w-36 font-semibold text-[var(--brand-ink)]">
                  {EXTERNAL_SYSTEM_LABELS[sys] ?? sys}
                </label>
                <input
                  disabled={!canWrite}
                  value={extDrafts[sys] ?? ""}
                  onChange={(e) =>
                    setExtDrafts((prev) => ({
                      ...prev,
                      [sys]: e.target.value,
                    }))
                  }
                  placeholder="Not set"
                  className="min-h-[36px] min-w-[160px] flex-1 rounded-lg border border-[var(--brand-border)] px-2.5 text-xs disabled:bg-neutral-100"
                />
                {canWrite ? (
                  <>
                    <button
                      type="button"
                      disabled={
                        extBusySystem === sys || !draftValue || !isExtDirty
                      }
                      onClick={() => void handleSaveExternalId(sys)}
                      className="min-h-[36px] rounded-lg bg-[var(--brand-primary)] px-3 font-semibold text-white disabled:opacity-40"
                    >
                      Save ID
                    </button>
                    {stored ? (
                      <InlineConfirmButton
                        label="Remove ID"
                        confirmLabel={`Remove ${EXTERNAL_SYSTEM_LABELS[sys] ?? sys} ID`}
                        abortLabel="Keep ID"
                        busyLabel="Removing..."
                        busy={extBusySystem === sys}
                        onConfirm={() => handleDeleteExternalId(sys)}
                      />
                    ) : null}
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
