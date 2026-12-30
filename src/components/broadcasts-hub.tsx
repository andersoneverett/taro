"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { TaroEmptyState } from "@/components/taro-pizzazz";

export interface BroadcastListItem {
  id: string;
  title: string;
  subject: string;
  audience_type: string;
  segment_id: string | null;
  event_id: string | null;
  event_rsvp_scope: string | null;
  requires_financial_access: boolean;
  status: string;
  recipient_snapshot_count: number;
  sent_count: number;
  failed_count: number;
  suppressed_count: number;
  unknown_count: number;
  bounced_count: number;
  complained_count: number;
  created_at: string;
  updated_at: string;
}

interface BroadcastsHubProps {
  orgSlug: string;
  canCreate: boolean;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  initialBroadcasts: BroadcastListItem[];
  segments: Array<{ id: string; name: string }>;
  events: Array<{ id: string; title: string }>;
}

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-neutral-100 text-neutral-800" },
  queued: { label: "Queued", className: "bg-amber-50 text-amber-900" },
  sending: { label: "Sending", className: "bg-indigo-50 text-indigo-900" },
  sent: { label: "Sent", className: "bg-emerald-50 text-emerald-900" },
  cancelled: { label: "Canceled", className: "bg-red-50 text-red-900" },
};

export function BroadcastsHub({
  orgSlug,
  canCreate,
  isSuspended,
  isReadOnlyPlatformAdmin,
  initialBroadcasts,
  segments,
  events,
}: BroadcastsHubProps) {
  const router = useRouter();
  const [broadcasts] = useState<BroadcastListItem[]>(initialBroadcasts);
  const [showNew, setShowNew] = useState(false);

  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [bodyMarkdown, setBodyMarkdown] = useState("");
  const [audienceType, setAudienceType] = useState<"segment" | "event_attendees">(
    segments.length > 0 ? "segment" : "event_attendees",
  );
  const [segmentId, setSegmentId] = useState(segments[0]?.id ?? "");
  const [eventId, setEventId] = useState(events[0]?.id ?? "");
  const [eventRsvpScope, setEventRsvpScope] = useState<
    "confirmed" | "attended" | "all_active"
  >("all_active");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate) return;
    setCreating(true);
    setError(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/broadcasts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          subject,
          preview_text: previewText.trim() || null,
          body_markdown: bodyMarkdown,
          cta_label: ctaLabel.trim() || null,
          cta_url: ctaUrl.trim() || null,
          audience_type: audienceType,
          segment_id: audienceType === "segment" ? segmentId || null : null,
          event_id: audienceType === "event_attendees" ? eventId || null : null,
          event_rsvp_scope:
            audienceType === "event_attendees" ? eventRsvpScope : null,
        }),
      });
      const data = (await res.json()) as {
        broadcast?: { id: string };
        error?: string;
      };
      if (!res.ok || !data.broadcast) {
        setError(data.error ?? "Could not create broadcast draft.");
        return;
      }
      router.push(`/app/${orgSlug}/broadcasts/${data.broadcast.id}`);
      router.refresh();
    } catch {
      setError("Network error while creating broadcast.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
              Broadcast Emails
            </h1>
            <p className="mt-1 text-sm text-[var(--brand-muted)]">
              Send targeted campaign updates to saved lists or event attendees with one-click unsubscribe built in.
            </p>
          </div>
          {canCreate ? (
            <button
              type="button"
              onClick={() => setShowNew((prev) => !prev)}
              className="inline-flex min-h-[42px] items-center rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
            >
              {showNew ? "Close" : "New Broadcast"}
            </button>
          ) : null}
        </div>

        {isReadOnlyPlatformAdmin ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Creating and sending broadcasts is disabled in read-only Platform Admin mode.
          </p>
        ) : isSuspended ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            This workspace is currently suspended and read-only.
          </p>
        ) : null}

        {showNew && canCreate ? (
          <form
            onSubmit={handleCreate}
            className="mt-6 space-y-4 rounded-2xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] p-5"
          >
            <h2 className="text-base font-bold text-[var(--brand-ink)]">
              New Broadcast Draft
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="new-bc-title"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Campaign note (internal)
                </label>
                <input
                  id="new-bc-title"
                  required
                  maxLength={160}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Example: Weekend Canvass Push"
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="new-bc-subject"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Email Subject
                </label>
                <input
                  id="new-bc-subject"
                  required
                  maxLength={200}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Example: Join us Saturday morning"
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label
                  htmlFor="new-bc-preview"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Preview Text (optional)
                </label>
                <input
                  id="new-bc-preview"
                  maxLength={200}
                  value={previewText}
                  onChange={(e) => setPreviewText(e.target.value)}
                  placeholder="Example: Two hours of door knocking makes a real difference."
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="new-bc-audience-type"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Audience Type
                </label>
                <select
                  id="new-bc-audience-type"
                  value={audienceType}
                  onChange={(e) =>
                    setAudienceType(e.target.value as "segment" | "event_attendees")
                  }
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                >
                  <option value="segment">Saved Segment</option>
                  <option value="event_attendees">Event Attendees</option>
                </select>
              </div>
              {audienceType === "segment" ? (
                <div>
                  <label
                    htmlFor="new-bc-segment"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Saved Segment
                  </label>
                  <select
                    id="new-bc-segment"
                    required
                    value={segmentId}
                    onChange={(e) => setSegmentId(e.target.value)}
                    className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                  >
                    <option value="">Select a segment</option>
                    {segments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="new-bc-event"
                      className="block text-xs font-semibold text-[var(--brand-ink)]"
                    >
                      Published Event
                    </label>
                    <select
                      id="new-bc-event"
                      required
                      value={eventId}
                      onChange={(e) => setEventId(e.target.value)}
                      className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                    >
                      <option value="">Select an event</option>
                      {events.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="new-bc-scope"
                      className="block text-xs font-semibold text-[var(--brand-ink)]"
                    >
                      Attendee Scope
                    </label>
                    <select
                      id="new-bc-scope"
                      value={eventRsvpScope}
                      onChange={(e) =>
                        setEventRsvpScope(
                          e.target.value as "confirmed" | "attended" | "all_active",
                        )
                      }
                      className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                    >
                      <option value="all_active">Confirmed &amp; Attended</option>
                      <option value="confirmed">Confirmed only</option>
                      <option value="attended">Attended only</option>
                    </select>
                  </div>
                </div>
              )}
              <div className="sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="new-bc-body"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Message
                  </label>
                  <details className="text-xs text-[var(--brand-muted)]">
                    <summary className="cursor-pointer font-semibold text-[var(--brand-primary)]">
                      Formatting help
                    </summary>
                    <p className="mt-1 rounded-lg border border-[var(--brand-border)] bg-white px-3 py-2 text-[11px] text-[var(--brand-ink)]">
                      Use <span className="font-mono">**bold**</span>,{" "}
                      <span className="font-mono">*italic*</span>,{" "}
                      <span className="font-mono">- bullet</span> lines, and{" "}
                      <span className="font-mono">[link text](https://...)</span>.
                    </p>
                  </details>
                </div>
                <textarea
                  id="new-bc-body"
                  required
                  rows={5}
                  value={bodyMarkdown}
                  onChange={(e) => setBodyMarkdown(e.target.value)}
                  placeholder={"Example: Hi neighbors,\n\nWe have **two shifts** open this Saturday."}
                  className="mt-1 w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="new-bc-cta-label"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Button Label (optional)
                </label>
                <input
                  id="new-bc-cta-label"
                  maxLength={80}
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  placeholder="Sign Up for a Shift"
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="new-bc-cta-url"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Button URL (https://, optional)
                </label>
                <input
                  id="new-bc-cta-url"
                  type="url"
                  value={ctaUrl}
                  onChange={(e) => setCtaUrl(e.target.value)}
                  placeholder="https://example.org/events"
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                />
              </div>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950"
              >
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={creating}
              className="inline-flex min-h-[42px] items-center rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
            >
              {creating ? "Creating..." : "Create Draft"}
            </button>
          </form>
        ) : null}

        {broadcasts.length === 0 ? (
          <div className="mt-6">
            <TaroEmptyState
              compact
              title="No broadcast emails yet"
              description="Send your first campaign update to a saved segment or event attendee list whenever you're ready."
              action={
                canCreate && !showNew ? (
                  <button
                    type="button"
                    onClick={() => setShowNew(true)}
                    className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
                  >
                    New Broadcast
                  </button>
                ) : null
              }
            />
          </div>
        ) : (
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-[var(--brand-border)] text-xs text-[var(--brand-muted)] uppercase">
                <tr>
                  <th className="py-2 pr-4 font-semibold">Broadcast</th>
                  <th className="py-2 pr-4 font-semibold">Status</th>
                  <th className="py-2 pr-4 font-semibold">Sent</th>
                  <th className="py-2 pr-4 font-semibold">Suppressed</th>
                  <th className="py-2 pr-4 font-semibold">Unknown</th>
                  <th className="py-2 pr-4 font-semibold">Bounced</th>
                  <th className="py-2 font-semibold">Complaints</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--brand-border)]">
                {broadcasts.map((bc) => {
                  const badge = STATUS_BADGE[bc.status] ?? {
                    label: bc.status,
                    className: "bg-neutral-100 text-neutral-800",
                  };
                  return (
                    <tr key={bc.id}>
                      <td className="py-3 pr-4">
                        <Link
                          href={`/app/${orgSlug}/broadcasts/${bc.id}`}
                          className="font-semibold text-[var(--brand-ink)] hover:text-[var(--brand-primary)] hover:underline"
                        >
                          {bc.title}
                        </Link>
                        <p className="text-xs text-[var(--brand-muted)]">
                          {bc.subject}
                        </p>
                      </td>
                      <td className="py-3 pr-4">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-xs font-semibold">
                        {bc.sent_count}
                        {bc.recipient_snapshot_count > 0
                          ? ` / ${bc.recipient_snapshot_count}`
                          : ""}
                      </td>
                      <td className="py-3 pr-4 text-xs">{bc.suppressed_count}</td>
                      <td className="py-3 pr-4 text-xs">{bc.unknown_count}</td>
                      <td className="py-3 pr-4 text-xs">{bc.bounced_count}</td>
                      <td className="py-3 text-xs">{bc.complained_count}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
