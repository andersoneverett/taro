"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { detectUnresolvedPlaceholders } from "@/lib/calling/script-utils";

interface BroadcastDetail {
  id: string;
  title: string;
  subject: string;
  preview_text: string | null;
  body_markdown: string;
  cta_label: string | null;
  cta_url: string | null;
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
  queued_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  updated_at: string;
}

interface EstimateResult {
  eligible_count: number;
  segment_hash: string | null;
  estimated_drain_minutes: number;
  exceeds_cap: boolean;
}

interface BroadcastDetailComposerProps {
  orgSlug: string;
  actorEmail: string;
  canEdit: boolean;
  canSend: boolean;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  hasDisclosures: boolean;
  initialBroadcast: BroadcastDetail;
  initialSegmentHash: string | null;
  segments: Array<{ id: string; name: string }>;
  events: Array<{ id: string; title: string }>;
}

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  cancelled: "Canceled",
};

export function BroadcastDetailComposer({
  orgSlug,
  actorEmail,
  canEdit,
  canSend,
  isSuspended,
  isReadOnlyPlatformAdmin,
  hasDisclosures,
  initialBroadcast,
  initialSegmentHash,
  segments,
  events,
}: BroadcastDetailComposerProps) {
  const router = useRouter();
  const [broadcast, setBroadcast] = useState<BroadcastDetail>(initialBroadcast);
  const [title, setTitle] = useState(initialBroadcast.title);
  const [subject, setSubject] = useState(initialBroadcast.subject);
  const [previewText, setPreviewText] = useState(
    initialBroadcast.preview_text ?? "",
  );
  const [bodyMarkdown, setBodyMarkdown] = useState(
    initialBroadcast.body_markdown,
  );
  const [ctaLabel, setCtaLabel] = useState(initialBroadcast.cta_label ?? "");
  const [ctaUrl, setCtaUrl] = useState(initialBroadcast.cta_url ?? "");
  const [audienceType, setAudienceType] = useState<"segment" | "event_attendees">(
    initialBroadcast.audience_type === "event_attendees"
      ? "event_attendees"
      : "segment",
  );
  const [segmentId, setSegmentId] = useState(initialBroadcast.segment_id ?? "");
  const [eventId, setEventId] = useState(initialBroadcast.event_id ?? "");
  const [eventRsvpScope, setEventRsvpScope] = useState<
    "confirmed" | "attended" | "all_active"
  >(
    (initialBroadcast.event_rsvp_scope as
      | "confirmed"
      | "attended"
      | "all_active") ?? "all_active",
  );

  const [estimate, setEstimate] = useState<EstimateResult | null>(null);
  const [segmentHash, setSegmentHash] = useState<string | null>(
    initialSegmentHash,
  );
  const [busy, setBusy] = useState<
    "save" | "estimate" | "test" | "send" | "cancel" | "delete" | null
  >(null);
  const [confirmSend, setConfirmSend] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isDraft = broadcast.status === "draft";
  const isEditable = isDraft && canEdit;
  const isCancellable =
    (broadcast.status === "queued" || broadcast.status === "sending") &&
    canSend;

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isEditable) return;
    setBusy("save");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}`,
        {
          method: "PATCH",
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
            event_id:
              audienceType === "event_attendees" ? eventId || null : null,
            event_rsvp_scope:
              audienceType === "event_attendees" ? eventRsvpScope : null,
          }),
        },
      );
      const data = (await res.json()) as {
        broadcast?: BroadcastDetail;
        error?: string;
      };
      if (!res.ok || !data.broadcast) {
        setError(data.error ?? "Could not save broadcast draft.");
        return;
      }
      setBroadcast(data.broadcast);
      setEstimate(null);
      setFeedback("Draft saved.");
    } catch {
      setError("Network error while saving draft.");
    } finally {
      setBusy(null);
    }
  }

  async function handleEstimate() {
    setBusy("estimate");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}/estimate`,
      );
      const data = (await res.json()) as EstimateResult & { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not estimate eligible recipients.");
        return;
      }
      setEstimate(data);
      if (data.segment_hash !== null) {
        setSegmentHash(data.segment_hash);
      }
    } catch {
      setError("Network error while estimating recipients.");
    } finally {
      setBusy(null);
    }
  }

  async function handleTestSend() {
    if (!canEdit) return;
    setBusy("test");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}/test-send`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        sent_to?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Could not send test email.");
        return;
      }
      setFeedback(`Test email sent to ${data.sent_to ?? actorEmail}.`);
    } catch {
      setError("Network error while sending test email.");
    } finally {
      setBusy(null);
    }
  }

  async function handleQueueSend() {
    if (!canSend || !isDraft) return;
    setBusy("send");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}/send`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected_updated_at: broadcast.updated_at,
            ...(broadcast.audience_type === "segment" && segmentHash
              ? { expected_segment_hash: segmentHash }
              : {}),
          }),
        },
      );
      const data = (await res.json()) as {
        broadcast?: BroadcastDetail;
        error?: string;
      };
      if (!res.ok || !data.broadcast) {
        setError(data.error ?? "Could not queue broadcast for sending.");
        setConfirmSend(false);
        return;
      }
      setBroadcast(data.broadcast);
      setConfirmSend(false);
      setFeedback("Broadcast queued for delivery.");
      router.refresh();
    } catch {
      setError("Network error while queuing broadcast.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel() {
    if (!isCancellable) return;
    setBusy("cancel");
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}/cancel`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        broadcast?: BroadcastDetail;
        error?: string;
      };
      if (!res.ok || !data.broadcast) {
        setError(data.error ?? "Could not cancel broadcast.");
        return;
      }
      setBroadcast(data.broadcast);
      setFeedback("Broadcast canceled. Pending sends will not be delivered.");
      router.refresh();
    } catch {
      setError("Network error while canceling broadcast.");
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    if (!isEditable) return;
    setBusy("delete");
    setError(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/broadcasts/${broadcast.id}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not delete broadcast draft.");
        return;
      }
      router.push(`/app/${orgSlug}/broadcasts`);
      router.refresh();
    } catch {
      setError("Network error while deleting draft.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-wider text-[var(--brand-primary)] uppercase">
              Status: {STATUS_LABELS[broadcast.status] ?? broadcast.status}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
              {broadcast.title}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDraft ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleEstimate}
                className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
              >
                {busy === "estimate" ? "Checking..." : "Estimate Audience"}
              </button>
            ) : null}
            {canEdit ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleTestSend}
                className="inline-flex min-h-[40px] items-center rounded-xl border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
              >
                {busy === "test" ? "Sending..." : "Send Test to Me"}
              </button>
            ) : null}
            {isCancellable ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleCancel}
                className="inline-flex min-h-[40px] items-center rounded-xl border border-red-300 bg-red-50 px-4 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-60"
              >
                {busy === "cancel" ? "Canceling..." : "Cancel Broadcast"}
              </button>
            ) : null}
          </div>
        </div>

        {isReadOnlyPlatformAdmin ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Viewing in read-only Platform Admin mode.
          </p>
        ) : isSuspended ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            This workspace is currently suspended and read-only.
          </p>
        ) : null}

        {!hasDisclosures ? (
          <p className="mt-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3 text-xs text-[var(--brand-muted)]">
            Tip: Add a <strong>Paid for by</strong> disclosure and <strong>Mailing Address</strong> in Workspace Settings to display them in broadcast email footers.
          </p>
        ) : null}

        {/* Delivery Stats */}
        {!isDraft ? (
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-6">
            {[
              ["Queued", broadcast.recipient_snapshot_count],
              ["Sent", broadcast.sent_count],
              ["Suppressed", broadcast.suppressed_count],
              ["Failed", broadcast.failed_count],
              ["Unknown", broadcast.unknown_count],
              ["Bounced / Complained", `${broadcast.bounced_count} / ${broadcast.complained_count}`],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3"
              >
                <p className="text-[10px] font-bold text-[var(--brand-muted)] uppercase">
                  {label}
                </p>
                <p className="mt-1 text-lg font-bold text-[var(--brand-ink)]">
                  {value}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {estimate ? (
          <div className="mt-5 rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-4 py-3 text-sm text-[var(--brand-ink)]">
            Eligible recipients: <strong>{estimate.eligible_count}</strong>
            {estimate.exceeds_cap ? (
              <span className="ml-2 font-semibold text-red-800">
                (Exceeds 5,000 limit)
              </span>
            ) : estimate.eligible_count === 0 ? (
              <span className="ml-2 text-xs font-medium text-amber-900">
                — Choose a different segment or event with eligible supporters before sending.
              </span>
            ) : null}
          </div>
        ) : null}

        {(() => {
          const placeholders = detectUnresolvedPlaceholders(`${subject} ${bodyMarkdown}`);
          if (!isDraft || placeholders.length === 0) return null;
          return (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
            >
              Heads up — unresolved placeholder{placeholders.length === 1 ? "" : "s"} found:{" "}
              <span className="font-mono font-semibold">{placeholders.join(", ")}</span>.
              Double-check your subject and body before sending.
            </p>
          );
        })()}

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

        <form onSubmit={handleSave} className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="bc-title"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Internal Title
            </label>
            <input
              id="bc-title"
              required
              disabled={!isEditable}
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="bc-subject"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Email Subject
            </label>
            <input
              id="bc-subject"
              required
              disabled={!isEditable}
              maxLength={200}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="bc-preview"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Preview Text (optional)
            </label>
            <input
              id="bc-preview"
              disabled={!isEditable}
              maxLength={200}
              value={previewText}
              onChange={(e) => setPreviewText(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="bc-audience-type"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Audience Type
            </label>
            <select
              id="bc-audience-type"
              disabled={!isEditable}
              value={audienceType}
              onChange={(e) =>
                setAudienceType(e.target.value as "segment" | "event_attendees")
              }
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            >
              <option value="segment">Saved Segment</option>
              <option value="event_attendees">Event Attendees</option>
            </select>
          </div>
          {audienceType === "segment" ? (
            <div>
              <label
                htmlFor="bc-segment"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                Saved Segment
              </label>
              <select
                id="bc-segment"
                disabled={!isEditable}
                value={segmentId}
                onChange={(e) => setSegmentId(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
              >
                <option value="">Select a segment</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-[var(--brand-muted)]">
                Need a new list?{" "}
                <a
                  href={`/app/${orgSlug}/people`}
                  className="font-semibold text-[var(--brand-primary)] underline"
                >
                  Create a saved segment in People →
                </a>
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="bc-event"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Published Event
                </label>
                <select
                  id="bc-event"
                  disabled={!isEditable}
                  value={eventId}
                  onChange={(e) => setEventId(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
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
                  htmlFor="bc-scope"
                  className="block text-xs font-semibold text-[var(--brand-ink)]"
                >
                  Attendee Scope
                </label>
                <select
                  id="bc-scope"
                  disabled={!isEditable}
                  value={eventRsvpScope}
                  onChange={(e) =>
                    setEventRsvpScope(
                      e.target.value as "confirmed" | "attended" | "all_active",
                    )
                  }
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
                >
                  <option value="all_active">Confirmed &amp; Attended</option>
                  <option value="confirmed">Confirmed only</option>
                  <option value="attended">Attended only</option>
                </select>
              </div>
            </div>
          )}
          <div className="sm:col-span-2">
            <label
              htmlFor="bc-body"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Message Body (Markdown)
            </label>
            <textarea
              id="bc-body"
              required
              disabled={!isEditable}
              rows={8}
              value={bodyMarkdown}
              onChange={(e) => setBodyMarkdown(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 py-2.5 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="bc-cta-label"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Button Label (optional)
            </label>
            <input
              id="bc-cta-label"
              disabled={!isEditable}
              maxLength={80}
              value={ctaLabel}
              onChange={(e) => setCtaLabel(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="bc-cta-url"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Button URL (https://, optional)
            </label>
            <input
              id="bc-cta-url"
              type="url"
              disabled={!isEditable}
              value={ctaUrl}
              onChange={(e) => setCtaUrl(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>

          {isEditable ? (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 sm:col-span-2">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={busy !== null}
                  className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border-strong)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
                >
                  {busy === "save" ? "Saving..." : "Save Draft"}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={handleDelete}
                  className="inline-flex min-h-[42px] items-center rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
                >
                  {busy === "delete" ? "Deleting..." : "Delete Draft"}
                </button>
              </div>
              {canSend ? (
                confirmSend ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={handleQueueSend}
                      className="inline-flex min-h-[42px] items-center rounded-xl bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
                    >
                      {busy === "send" ? "Queuing..." : "Confirm Queue & Send"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmSend(false)}
                      className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-muted)]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null || estimate?.eligible_count === 0}
                    onClick={() => setConfirmSend(true)}
                    className="inline-flex min-h-[42px] items-center rounded-lg bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-50"
                  >
                    Queue &amp; Send Broadcast
                  </button>
                )
              ) : null}
            </div>
          ) : null}
        </form>
      </section>
    </div>
  );
}
