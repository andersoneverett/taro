"use client";

import { useState, type FormEvent } from "react";

export interface OrgMemberItem {
  membership_id: string;
  user_id: string;
  email: string;
  role: string;
  can_call_time: boolean;
  created_at: string;
}

interface OrgMembersManagerProps {
  orgSlug: string;
  isSuspended: boolean;
  initialMembers: OrgMemberItem[];
}

export function OrgMembersManager({
  orgSlug,
  isSuspended,
  initialMembers,
}: OrgMembersManagerProps) {
  const [members, setMembers] = useState<OrgMemberItem[]>(initialMembers);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "organizer">("organizer");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    if (isSuspended) {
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
          ? "Existing user added to this organization and sent a sign-in link."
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
    if (isSuspended) {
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
      setFeedback("Member role updated.");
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
    if (isSuspended) {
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
    if (isSuspended) {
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
      setFeedback("Member removed.");
      await reloadMembers();
    } catch {
      setError("Network error while removing member.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-6 space-y-6">
      <form
        onSubmit={handleInvite}
        className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-5"
      >
        <div className="min-w-[220px] flex-1">
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Invite Email
          </label>
          <input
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
          <label className="block text-xs font-semibold text-[var(--brand-ink)]">
            Role
          </label>
          <select
            disabled={isSuspended}
            value={role}
            onChange={(e) => setRole(e.target.value as "admin" | "organizer")}
            className="mt-1 min-h-[44px] rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
          >
            <option value="organizer">organizer</option>
            <option value="admin">admin</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={isSuspended || busyId === "invite"}
          className="min-h-[44px] rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          {busyId === "invite" ? "Sending..." : "Invite Member"}
        </button>
      </form>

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

      {members.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-10 text-center text-sm text-[var(--brand-muted)]">
          No team members yet.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--brand-border)] overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          {members.map((member) => (
            <li
              key={member.membership_id}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-[var(--brand-canvas)]/60"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-[var(--brand-ink)]">
                  {member.email}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${
                      member.role === "admin"
                        ? "border-[var(--brand-primary)]/30 bg-[var(--brand-surface)] text-[var(--brand-primary)]"
                        : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-muted)]"
                    }`}
                  >
                    {member.role}
                  </span>
                  {member.role === "organizer" && member.can_call_time ? (
                    <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold tracking-wide text-amber-950 uppercase">
                      Call Time / Donor Access
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {member.role === "organizer" ? (
                  <button
                    type="button"
                    aria-pressed={member.can_call_time}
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
                    isSuspended || busyId === `role:${member.membership_id}`
                  }
                  value={member.role}
                  onChange={(e) =>
                    handleRoleChange(
                      member.membership_id,
                      e.target.value as "admin" | "organizer",
                    )
                  }
                  className="min-h-[38px] rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-medium focus:border-[var(--brand-primary)] focus:outline-none disabled:bg-neutral-100"
                >
                  <option value="organizer">organizer</option>
                  <option value="admin">admin</option>
                </select>
                <button
                  type="button"
                  disabled={
                    isSuspended || busyId === `remove:${member.membership_id}`
                  }
                  onClick={() => handleRemove(member.membership_id)}
                  className="min-h-[38px] rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
