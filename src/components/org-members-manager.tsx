"use client";

import { useState, type FormEvent } from "react";

export interface OrgMemberItem {
  membership_id: string;
  user_id: string;
  email: string;
  role: string;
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
        className="flex flex-wrap items-end gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
      >
        <div className="min-w-[220px] flex-1">
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            Invite Email
          </label>
          <input
            type="email"
            required
            disabled={isSuspended}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@campaign.org"
            className="mt-1 w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            Role
          </label>
          <select
            disabled={isSuspended}
            value={role}
            onChange={(e) => setRole(e.target.value as "admin" | "organizer")}
            className="mt-1 rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-sm disabled:bg-gray-100"
          >
            <option value="organizer">organizer</option>
            <option value="admin">admin</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={isSuspended || busyId === "invite"}
          className="rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
        >
          {busyId === "invite" ? "Sending..." : "Invite Member"}
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-3.5 py-2.5 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      <ul className="divide-y divide-[var(--brand-border)] rounded-xl border border-[var(--brand-border)] bg-white">
        {members.map((member) => (
          <li
            key={member.membership_id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
          >
            <div>
              <p className="text-sm font-medium text-[var(--brand-ink)]">
                {member.email}
              </p>
              <p className="text-xs text-[var(--brand-muted)]">
                Role: {member.role}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label={`Role for ${member.email}`}
                disabled={isSuspended || busyId === `role:${member.membership_id}`}
                value={member.role}
                onChange={(e) =>
                  handleRoleChange(
                    member.membership_id,
                    e.target.value as "admin" | "organizer",
                  )
                }
                className="rounded-lg border border-[var(--brand-border)] bg-white px-2.5 py-1.5 text-xs disabled:bg-gray-100"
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
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
