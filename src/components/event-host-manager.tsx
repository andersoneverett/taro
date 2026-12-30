"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { InlineConfirmButton } from "@/components/inline-confirm-button";

interface EventHostRow {
  id: string;
  event_id: string;
  person_id: string;
  first_name: string;
  last_name: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  walkin_count: number;
  created_at: string;
}

interface SupporterOption {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
}

interface EventHostManagerProps {
  orgSlug: string;
  eventId: string;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
}

export function EventHostManager({
  orgSlug,
  eventId,
  isSuspended,
  isReadOnlyPlatformAdmin,
}: EventHostManagerProps) {
  const isReadOnly = isSuspended || isReadOnlyPlatformAdmin;

  const [hosts, setHosts] = useState<EventHostRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SupporterOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedPersonId, setSelectedPersonId] = useState("");
  const [selectedLabel, setSelectedLabel] = useState("");
  const [manualPersonId, setManualPersonId] = useState("");
  const [minting, setMinting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // Raw /h/[token] URL is shown exactly once on creation.
  const [freshHostUrl, setFreshHostUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const loadHosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/hosts`,
        { cache: "no-store" },
      );
      const data = (await res.json()) as {
        hosts?: EventHostRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load host links.");
        return;
      }
      setHosts(data.hosts ?? []);
      setNowMs(Date.now());
    } catch {
      setError("Network error while loading host links.");
    } finally {
      setLoading(false);
    }
  }, [orgSlug, eventId]);

  useEffect(() => {
    let cancelled = false;
    async function fetchInitial() {
      try {
        const res = await fetch(
          `/api/orgs/${orgSlug}/events/${eventId}/hosts`,
          { cache: "no-store" },
        );
        const data = (await res.json()) as {
          hosts?: EventHostRow[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load host links.");
          return;
        }
        setHosts(data.hosts ?? []);
        setNowMs(Date.now());
      } catch {
        if (!cancelled) {
          setError("Network error while loading host links.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [orgSlug, eventId]);

  async function handleSearchSupporters() {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/people?search=${encodeURIComponent(q)}&limit=10`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as { people?: SupporterOption[] };
      setSearchResults(data.people ?? []);
    } catch {
      // Non-fatal search failure
    } finally {
      setSearching(false);
    }
  }

  async function handleCreateHost(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isReadOnly) {
      return;
    }
    const personId = (selectedPersonId || manualPersonId).trim();
    if (!personId) {
      setError("Select a supporter or enter a valid supporter ID.");
      return;
    }
    setMinting(true);
    setError(null);
    setFeedback(null);
    setFreshHostUrl(null);
    setCopiedUrl(false);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/hosts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ person_id: personId }),
        },
      );
      const data = (await res.json()) as {
        host_url?: string;
        error?: string;
      };
      if (!res.ok || !data.host_url) {
        setError(data.error ?? "Unable to create host check-in link.");
        return;
      }
      setFreshHostUrl(data.host_url);
      setSelectedPersonId("");
      setSelectedLabel("");
      setManualPersonId("");
      setSearchQuery("");
      setSearchResults([]);
      setFeedback("Host check-in link created. Copy it now — it will not be shown again.");
      await loadHosts();
    } catch {
      setError("Network error while creating host check-in link.");
    } finally {
      setMinting(false);
    }
  }

  async function handleRevoke(hostId: string) {
    if (isReadOnly) {
      return;
    }
    setRevokingId(hostId);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/events/${eventId}/hosts/${hostId}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to revoke host link.");
        return;
      }
      setFeedback("Host check-in link revoked.");
      await loadHosts();
    } catch {
      setError("Network error while revoking host link.");
    } finally {
      setRevokingId(null);
    }
  }

  async function handleCopyUrl() {
    if (!freshHostUrl) return;
    try {
      await navigator.clipboard.writeText(freshHostUrl);
      setCopiedUrl(true);
    } catch {
      setError("Could not copy automatically. Select the URL and copy it manually.");
    }
  }

  return (
    <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--brand-ink)]">
            Volunteer Host Check-In Links
          </h2>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Give trusted supporters a private link to check in volunteers, add walk-ins, and print a sign-in sheet without creating an organizer account.
          </p>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="mt-4 rounded-xl border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-4 py-3 text-sm text-[var(--brand-ink)]"
        >
          {feedback}
        </p>
      ) : null}

      {freshHostUrl ? (
        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-950">
            Copy this host link now — for security, it is only shown once.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              readOnly
              value={freshHostUrl}
              aria-label="New host check-in URL"
              className="min-h-[40px] min-w-[260px] flex-1 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-mono text-xs text-[var(--brand-ink)]"
            />
            <button
              type="button"
              onClick={handleCopyUrl}
              className="min-h-[40px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
            >
              {copiedUrl ? "Copied" : "Copy Link"}
            </button>
          </div>
        </div>
      ) : null}

      {!isReadOnlyPlatformAdmin ? (
        <form
          onSubmit={handleCreateHost}
          className="mt-4 space-y-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4"
        >
          <p className="text-xs font-semibold tracking-wide text-[var(--brand-ink)] uppercase">
            Create Host Link
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <label
                htmlFor="host-supporter-search"
                className="block text-xs font-medium text-[var(--brand-muted)]"
              >
                Search supporter by name or email
              </label>
              <input
                id="host-supporter-search"
                type="search"
                disabled={isReadOnly}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSearchSupporters();
                  }
                }}
                placeholder="Jordan Rivera"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 text-sm disabled:bg-neutral-100"
              />
            </div>
            <button
              type="button"
              disabled={isReadOnly || searching}
              onClick={() => void handleSearchSupporters()}
              className="min-h-[40px] rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-50"
            >
              {searching ? "Searching..." : "Search"}
            </button>
          </div>

          {searchResults.length > 0 ? (
            <ul className="divide-y divide-[var(--brand-border)] rounded-lg border border-[var(--brand-border)] bg-white">
              {searchResults.map((person) => {
                const fullName = `${person.first_name} ${person.last_name}`.trim();
                const isSelected = selectedPersonId === person.id;
                return (
                  <li key={person.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPersonId(person.id);
                        setSelectedLabel(`${fullName} (${person.email})`);
                        setManualPersonId("");
                      }}
                      className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs ${
                        isSelected
                          ? "bg-[var(--brand-surface)] font-semibold text-[var(--brand-primary)]"
                          : "hover:bg-[var(--brand-canvas)]"
                      }`}
                    >
                      <span>{fullName || "Unnamed supporter"}</span>
                      <span className="text-[var(--brand-muted)]">{person.email}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {selectedPersonId ? (
            <p className="text-xs font-medium text-[var(--brand-ink)]">
              Selected supporter: {selectedLabel}{" "}
              <button
                type="button"
                onClick={() => {
                  setSelectedPersonId("");
                  setSelectedLabel("");
                }}
                className="ml-1 text-[var(--brand-primary)] underline"
              >
                Clear
              </button>
            </p>
          ) : (
            <div>
              <label
                htmlFor="host-person-id"
                className="block text-xs font-medium text-[var(--brand-muted)]"
              >
                Or paste Supporter ID (UUID)
              </label>
              <input
                id="host-person-id"
                type="text"
                disabled={isReadOnly}
                value={manualPersonId}
                onChange={(e) => setManualPersonId(e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                className="mt-1 min-h-[40px] w-full rounded-lg border border-[var(--brand-border)] bg-white px-3 font-mono text-xs disabled:bg-neutral-100"
              />
            </div>
          )}

          <div>
            <button
              type="submit"
              disabled={isReadOnly || minting}
              className="min-h-[40px] rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
            >
              {minting ? "Creating..." : "Create Host Link"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="mt-5">
        {loading ? (
          <p className="text-sm text-[var(--brand-muted)]">Loading host links…</p>
        ) : hosts.length === 0 ? (
          <p className="text-sm text-[var(--brand-muted)]">
            No host check-in links have been created for this event yet.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--brand-border)] rounded-xl border border-[var(--brand-border)]">
            {hosts.map((host) => {
              const name = `${host.first_name} ${host.last_name}`.trim() || "Supporter";
              const isRevoked = Boolean(host.revoked_at);
              const isExpired =
                !isRevoked && Date.parse(host.expires_at) <= nowMs;
              return (
                <li
                  key={host.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--brand-ink)]">
                        {name}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
                          isRevoked
                            ? "border-red-200 bg-red-50 text-red-800"
                            : isExpired
                              ? "border-amber-200 bg-amber-50 text-amber-950"
                              : "border-emerald-200 bg-emerald-50 text-emerald-900"
                        }`}
                      >
                        {isRevoked ? "Revoked" : isExpired ? "Expired" : "Active"}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                      Expires {new Date(host.expires_at).toLocaleDateString()} · Walk-ins
                      added: {host.walkin_count}
                      {host.last_used_at
                        ? ` · Last used ${new Date(host.last_used_at).toLocaleDateString()}`
                        : ""}
                    </p>
                  </div>
                  {!isReadOnlyPlatformAdmin && !isRevoked ? (
                    <InlineConfirmButton
                      label="Revoke"
                      confirmLabel="Revoke host link"
                      abortLabel="Keep"
                      busyLabel="Revoking..."
                      busy={revokingId === host.id}
                      disabled={isReadOnly}
                      onConfirm={() => handleRevoke(host.id)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
