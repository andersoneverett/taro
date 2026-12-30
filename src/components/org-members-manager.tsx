"use client";

import { useMemo, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";
import { formatMemberRoleLabel } from "@/lib/ui/format";

export interface OrgMemberItem {
  membership_id: string;
  user_id: string;
  email: string;
  display_name?: string | null;
  role: string;
  can_call_time: boolean;
  invite_status?: "active" | "invited";
  last_active_at?: string | null;
  created_at: string;
}

interface OrgMembersManagerProps {
  orgSlug: string;
  currentUserId?: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin?: boolean;
  initialMembers: OrgMemberItem[];
}

const ROLE_DESCRIPTIONS: Record<"admin" | "organizer", string> = {
  admin:
    "Full workspace control: team roles, settings, email templates, and Call Time / Donor Access (requires an authenticator app (2FA)).",
  organizer:
    "Manages events, check-in, supporters, field logs, and volunteer calling. Cannot change workspace settings or team roles.",
};

function formatLastActive(iso: string | null | undefined): string {
  if (!iso) {
    return "Not signed in yet";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Not signed in yet";
  }
  return `Last active ${date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })}`;
}

export function OrgMembersManager({
  orgSlug,
  currentUserId,
  isSuspended,
  isReadOnlyPlatformAdmin = false,
  initialMembers,
}: OrgMembersManagerProps) {
  const isReadOnly = isSuspended || isReadOnlyPlatformAdmin;
  const [members, setMembers] = useState<OrgMemberItem[]>(initialMembers);
  const [memberSearch, setMemberSearch] = useState("");
  const [visibleMembersCount, setVisibleMembersCount] = useState(20);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "organizer">("organizer");
  const [pendingRoles, setPendingRoles] = useState<
    Record<string, "admin" | "organizer">
  >({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const adminCount = useMemo(
    () => members.filter((m) => m.role === "admin").length,
    [members],
  );

  async function reloadMembers() {
    const res = await fetch(`/api/orgs/${orgSlug}/members`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { members: OrgMemberItem[] };
      setMembers(data.members);
    }
  }

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReadOnly) {
      return;
    }
    setBusyId("invite");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role }),
      });
      const data = (await res.json()) as {
        error?: string;
        member?: { existingUser: boolean };
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to invite member.");
        return;
      }
      setEmail("");
      setFeedback(
        data.member?.existingUser
          ? "Existing user added to this workspace and sent a sign-in link."
          : "Invitation email sent.",
      );
      await reloadMembers();
    } catch {
      setError("Network error while inviting member.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRoleChange(
    membershipId: string,
    nextRole: "admin" | "organizer",
  ) {
    if (isReadOnly) {
      return;
    }
    setBusyId(`role:${membershipId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members/${membershipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: nextRole }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update role.");
        return;
      }
      setPendingRoles((prev) => {
        const next = { ...prev };
        delete next[membershipId];
        return next;
      });
      setFeedback(`Member role updated to ${formatMemberRoleLabel(nextRole)}.`);
      await reloadMembers();
    } catch {
      setError("Network error while updating role.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCallTimeToggle(
    membershipId: string,
    nextValue: boolean,
  ) {
    if (isReadOnly) {
      return;
    }
    setBusyId(`cap:${membershipId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members/${membershipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ can_call_time: nextValue }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to update Call Time access.");
        return;
      }
      setFeedback(
        nextValue
          ? "Call Time / Donor Access enabled (requires an authenticator app (2FA) for financial actions)."
          : "Call Time / Donor Access disabled.",
      );
      await reloadMembers();
    } catch {
      setError("Network error while updating Call Time access.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemove(membershipId: string) {
    if (isReadOnly) {
      return;
    }
    setBusyId(`remove:${membershipId}`);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members/${membershipId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to remove member.");
        return;
      }
      setFeedback("Member removed from this workspace.");
      await reloadMembers();
    } catch {
      setError("Network error while removing member.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-6 space-y-6">
      <div className="grid gap-3 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)]/70 p-4 text-xs text-[var(--brand-muted)] sm:grid-cols-2">
        <div>
          <p className="font-semibold text-[var(--brand-ink)]">Admin</p>
          <p className="mt-0.5">{ROLE_DESCRIPTIONS.admin}</p>
        </div>
        <div>
          <p className="font-semibold text-[var(--brand-ink)]">Organizer</p>
          <p className="mt-0.5">{ROLE_DESCRIPTIONS.organizer}</p>
        </div>
      </div>

      {!isReadOnlyPlatformAdmin ? (
      <form
        onSubmit={handleInvite}
        className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-5"
      >
        <div className="min-w-[220px] flex-1">
          <label
            htmlFor="invite-member-email"
            className="block text-xs font-semibold text-[var(--brand-ink)]"
          >
            Invite Email
          </label>
          <input
            id="invite-member-email"
            type="email"
            required
            disabled={isSuspended}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@campaign.org"
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
          />
        </div>
        <div>
          <label
            htmlFor="invite-member-role"
            className="block text-xs font-semibold text-[var(--brand-ink)]"
          >
            Role
          </label>
          <select
            id="invite-member-role"
            disabled={isSuspended}
            value={role}
            onChange={(e) => setRole(e.target.value as "admin" | "organizer")}
            className="mt-1 min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
          >
            <option value="organizer">Organizer</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={isReadOnly || busyId === "invite"}
          className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          {busyId === "invite" ? "Sending..." : "Invite Member"}
        </button>
      </form>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          {feedback}
        </p>
      ) : null}

      {members.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
            Team Members ({members.length})
          </p>
          <div className="w-full sm:w-64">
            <label htmlFor="team-member-search" className="sr-only">
              Search team members
            </label>
            <input
              id="team-member-search"
              type="search"
              value={memberSearch}
              onChange={(e) => {
                setMemberSearch(e.target.value);
                setVisibleMembersCount(20);
              }}
              placeholder="Search team by name or email..."
              className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
            />
          </div>
        </div>
      ) : null}

      {(() => {
        const q = memberSearch.trim().toLowerCase();
        const filteredMembers = q
          ? members.filter(
              (m) =>
                m.email.toLowerCase().includes(q) ||
                (m.display_name ?? "").toLowerCase().includes(q) ||
                formatMemberRoleLabel(m.role).toLowerCase().includes(q),
            )
          : members;
        const displayedMembers = filteredMembers.slice(0, visibleMembersCount);
        if (displayedMembers.length === 0) {
          return (
            <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center text-sm text-[var(--brand-muted)]">
              {q ? "No team members match your search." : "No team members yet."}
            </div>
          );
        }
        return (
        <>
        <ul className="divide-y divide-[var(--brand-border)] overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          {displayedMembers.map((member) => {
            const isSelf = Boolean(currentUserId && member.user_id === currentUserId);
            const isSoleAdmin = member.role === "admin" && adminCount <= 1;
            const removeBlockedReason = isSelf
              ? "You can't remove yourself"
              : isSoleAdmin
                ? "Keep at least one admin"
                : null;
            const selectedRole =
              pendingRoles[member.membership_id] ??
              (member.role as "admin" | "organizer");
            const hasPendingRoleChange = selectedRole !== member.role;
            const isActive = member.invite_status !== "invited";

            return (
              <li
                key={member.membership_id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-[var(--brand-canvas)]/60"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-semibold text-[var(--brand-ink)]">
                      {member.display_name ?? member.email}
                    </p>
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${
                        isActive
                          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                          : "border-amber-200 bg-amber-50 text-amber-900"
                      }`}
                    >
                      {isActive ? "Active" : "Invite pending"}
                    </span>
                  </div>
                  {member.display_name ? (
                    <p className="truncate text-xs text-[var(--brand-muted)]">
                      {member.email}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--brand-muted)]">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${
                        member.role === "admin"
                          ? "border-[var(--brand-primary)]/30 bg-[var(--brand-surface)] text-[var(--brand-primary)]"
                          : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                      }`}
                    >
                      {formatMemberRoleLabel(member.role)}
                    </span>
                    <span>{formatLastActive(member.last_active_at)}</span>
                    {member.role === "admin" ? (
                      <span className="inline-flex rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2 py-0.5 text-[10px] font-medium text-[var(--brand-ink)]">
                        Call Time included with Admin
                      </span>
                    ) : member.can_call_time ? (
                      <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold tracking-wide text-amber-950 uppercase">
                        Call Time / Donor Access (2FA required)
                      </span>
                    ) : null}
                  </div>
                </div>

                {!isReadOnlyPlatformAdmin ? (
                <div className="flex flex-wrap items-center gap-2">
                  {member.role === "organizer" ? (
                    <button
                      type="button"
                      aria-pressed={member.can_call_time}
                      title={
                        member.can_call_time
                          ? "Granted: allows donor call time and pledge logging (requires an authenticator app (2FA))."
                          : "Grant Call Time / Donor Access (requires an authenticator app (2FA) for financial actions)."
                      }
                      disabled={
                        isSuspended || busyId === `cap:${member.membership_id}`
                      }
                      onClick={() =>
                        handleCallTimeToggle(
                          member.membership_id,
                          !member.can_call_time,
                        )
                      }
                      className={`min-h-[38px] rounded-lg border px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        member.can_call_time
                          ? "border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100"
                          : "border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                      }`}
                    >
                      {member.can_call_time
                        ? "Disable Call Time"
                        : "Enable Call Time"}
                    </button>
                  ) : null}

                  <select
                    aria-label={`Role for ${member.email}`}
                    disabled={
                      isSuspended ||
                      isSoleAdmin ||
                      busyId === `role:${member.membership_id}`
                    }
                    title={
                      isSoleAdmin
                        ? "Cannot demote the sole workspace admin. Promote another teammate first."
                        : undefined
                    }
                    value={selectedRole}
                    onChange={(e) => {
                      const next = e.target.value as "admin" | "organizer";
                      setPendingRoles((prev) => {
                        if (next === member.role) {
                          const copy = { ...prev };
                          delete copy[member.membership_id];
                          return copy;
                        }
                        return { ...prev, [member.membership_id]: next };
                      });
                    }}
                    className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-medium focus:border-[var(--brand-primary)] focus:outline-none disabled:cursor-not-allowed disabled:bg-neutral-100"
                  >
                    <option value="organizer">Organizer</option>
                    <option value="admin">Admin</option>
                  </select>

                  {hasPendingRoleChange ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === `role:${member.membership_id}`}
                        onClick={() =>
                          handleRoleChange(member.membership_id, selectedRole)
                        }
                        className="min-h-[36px] rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                      >
                        {busyId === `role:${member.membership_id}`
                          ? "Updating..."
                          : `Change role to ${formatMemberRoleLabel(selectedRole)}`}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `role:${member.membership_id}`}
                        onClick={() =>
                          setPendingRoles((prev) => {
                            const copy = { ...prev };
                            delete copy[member.membership_id];
                            return copy;
                          })
                        }
                        className="min-h-[36px] rounded-lg border border-neutral-300 bg-white px-3 text-xs font-medium text-neutral-800 hover:bg-neutral-100"
                      >
                        Keep {formatMemberRoleLabel(member.role)}
                      </button>
                    </span>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2">
                    <InlineConfirmButton
                      label="Remove Member"
                      confirmLabel={`Remove ${member.display_name ?? member.email} — revokes workspace access`}
                      abortLabel="Keep Member"
                      busyLabel="Removing..."
                      busy={busyId === `remove:${member.membership_id}`}
                      disabled={isSuspended || isSoleAdmin || isSelf}
                      title={
                        isSelf
                          ? "You can't remove yourself from this workspace."
                          : isSoleAdmin
                            ? "Keep at least one admin. Promote another teammate to Admin first."
                            : undefined
                      }
                      onConfirm={() => handleRemove(member.membership_id)}
                    />
                    {removeBlockedReason ? (
                      <span className="text-[11px] font-medium text-[var(--brand-muted)]">
                        {removeBlockedReason}
                      </span>
                    ) : null}
                  </div>
                </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {filteredMembers.length > visibleMembersCount ? (
          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={() => setVisibleMembersCount((prev) => prev + 20)}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Show more members ({filteredMembers.length - visibleMembersCount} remaining)
            </button>
          </div>
        ) : null}
        </>
        );
      })()}
    </div>
  );
}
