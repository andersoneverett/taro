"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  groupEventsBySeries,
  type PublicOrgEventCard,
} from "@/lib/events/series-grouping";
import {
  formatEventTypeLabel,
  formatLocationTypeLabel,
  formatShiftDateChip,
  formatShiftTimeRange,
} from "@/lib/ui/format";

interface PublicOrgEventsListProps {
  orgSlug: string;
  orgTimezone: string;
  brandColor: string;
  headerInk: "#FFFFFF" | "#1B1426";
  attrSuffix: string;
  events: PublicOrgEventCard[];
  initialTag?: string;
}

const PAGE_SIZE = 10;
const EVENT_TYPES = [
  "all",
  "canvass",
  "phonebank",
  "meeting",
  "training",
  "fundraiser",
  "other",
] as const;
const LOCATION_FORMATS = ["all", "in_person", "virtual", "hybrid"] as const;

export function PublicOrgEventsList({
  orgSlug,
  orgTimezone,
  brandColor,
  headerInk,
  attrSuffix,
  events,
  initialTag = "",
}: PublicOrgEventsListProps) {
  const [search, setSearch] = useState("");
  const [eventTypeFilter, setEventTypeFilter] = useState<string>("all");
  const [formatFilter, setFormatFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>(initialTag.trim().toLowerCase());
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedSeries, setExpandedSeries] = useState<Record<string, boolean>>({});

  const availableTypes = useMemo(() => {
    const present = new Set(events.map((e) => e.event_type));
    return EVENT_TYPES.filter((t) => t === "all" || present.has(t));
  }, [events]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((ev) => {
      if (eventTypeFilter !== "all" && ev.event_type !== eventTypeFilter) {
        return false;
      }
      if (formatFilter !== "all" && ev.location_type !== formatFilter) {
        return false;
      }
      if (tagFilter) {
        const tags = (ev.event_tags ?? []).map((t) => t.toLowerCase());
        if (!tags.includes(tagFilter)) {
          return false;
        }
      }
      if (q) {
        const hit =
          ev.title.toLowerCase().includes(q) ||
          formatEventTypeLabel(ev.event_type).toLowerCase().includes(q) ||
          (ev.address_text ?? "").toLowerCase().includes(q) ||
          (ev.event_tags ?? []).some((t) => t.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [events, search, eventTypeFilter, formatFilter, tagFilter]);

  const grouped = useMemo(() => groupEventsBySeries(filtered), [filtered]);
  const displayed = grouped.slice(0, visibleCount);
  const hasMore = grouped.length > visibleCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          {grouped.length} Upcoming Event{grouped.length === 1 ? "" : "s"}
        </h2>
        <div className="w-full sm:w-64">
          <label htmlFor="public-events-search" className="sr-only">
            Search upcoming events
          </label>
          <input
            id="public-events-search"
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            placeholder="Search events..."
            className="min-h-[40px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
      </div>

      {/* Type and format filter pills */}
      <div className="flex flex-wrap items-center gap-2">
        {availableTypes.map((type) => {
          const active = eventTypeFilter === type;
          return (
            <button
              key={type}
              type="button"
              onClick={() => {
                setEventTypeFilter(type);
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-[34px] rounded-full border px-3 text-xs font-semibold transition-colors ${
                active
                  ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                  : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              }`}
            >
              {type === "all" ? "All types" : formatEventTypeLabel(type)}
            </button>
          );
        })}
        <span className="mx-1 h-4 w-px bg-[var(--brand-border)]" aria-hidden="true" />
        {LOCATION_FORMATS.map((fmt) => {
          const active = formatFilter === fmt;
          return (
            <button
              key={fmt}
              type="button"
              onClick={() => {
                setFormatFilter(fmt);
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-[34px] rounded-full border px-3 text-xs font-semibold transition-colors ${
                active
                  ? "border-[var(--brand-ink)] bg-[var(--brand-ink)] text-white"
                  : "border-[var(--brand-border)] bg-white text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              }`}
            >
              {fmt === "all" ? "All formats" : formatLocationTypeLabel(fmt)}
            </button>
          );
        })}
        {tagFilter ? (
          <button
            type="button"
            onClick={() => {
              setTagFilter("");
              setVisibleCount(PAGE_SIZE);
            }}
            className="min-h-[34px] rounded-full border border-[var(--brand-primary)] bg-[var(--brand-surface)] px-3 text-xs font-semibold text-[var(--brand-primary-hover)] hover:bg-[var(--brand-primary)] hover:text-white"
          >
            #{tagFilter} ×
          </button>
        ) : null}
      </div>

      {displayed.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-8 text-center text-sm text-[var(--brand-muted)]">
          No upcoming events match your filters.
        </div>
      ) : (
        displayed.map(({ primary: event, moreOccurrences }) => {
          const activeShifts = event.shifts.filter((s) => s.status === "active");
          const nextShift = activeShifts[0];
          const dateChip = nextShift
            ? formatShiftDateChip(nextShift.starts_at, orgTimezone)
            : null;

          const hasUnlimited = activeShifts.some((s) => s.capacity === null);
          const totalRemaining = activeShifts.reduce(
            (acc, s) =>
              acc +
              (s.capacity !== null
                ? Math.max(0, s.capacity - s.taken_spots)
                : 0),
            0,
          );
          const allFull =
            activeShifts.length > 0 && !hasUnlimited && totalRemaining === 0;
          const waitlistAvailable = activeShifts.some(
            (s) =>
              s.waitlist_enabled &&
              (s.has_waitlist ||
                (s.capacity !== null && s.taken_spots >= s.capacity)),
          );
          const seriesKey = event.series_id ?? event.id;
          const isExpanded = Boolean(expandedSeries[seriesKey]);

          return (
            <article
              key={event.id}
              className="group rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm transition-shadow hover:shadow-md sm:p-6"
            >
              <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                {dateChip ? (
                  <div
                    className="flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] text-center"
                    aria-hidden="true"
                  >
                    <span className="text-[11px] font-bold tracking-wider text-[var(--brand-primary)]">
                      {dateChip.month}
                    </span>
                    <span className="text-2xl leading-none font-bold text-[var(--brand-ink)]">
                      {dateChip.day}
                    </span>
                  </div>
                ) : null}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand-primary)]">
                      {formatEventTypeLabel(event.event_type)}
                    </span>
                    <span className="inline-flex items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2.5 py-0.5 text-xs font-medium text-[var(--brand-muted)]">
                      {formatLocationTypeLabel(event.location_type)}
                    </span>
                    {event.event_tags && event.event_tags.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {event.event_tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            setTagFilter(tag.toLowerCase());
                            setVisibleCount(PAGE_SIZE);
                          }}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                            tagFilter === tag.toLowerCase()
                              ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                              : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-primary-hover)] hover:bg-[var(--brand-surface)]"
                          }`}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {moreOccurrences.length > 0 ? (
                      <span className="inline-flex items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand-primary)]">
                        Recurring series
                      </span>
                    ) : null}
                    {activeShifts.length > 0 ? (
                      waitlistAvailable && allFull ? (
                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                          Waitlist available
                        </span>
                      ) : allFull ? (
                        <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-800">
                          Shift full
                        </span>
                      ) : waitlistAvailable ? (
                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                          Waitlist available
                        </span>
                      ) : !hasUnlimited ? (
                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                          {totalRemaining} spot{totalRemaining === 1 ? "" : "s"}{" "}
                          left
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                          Open spots
                        </span>
                      )
                    ) : null}
                  </div>

                  <h3 className="mt-2.5 text-xl font-bold tracking-tight text-[var(--brand-ink)]">
                    <Link
                      href={`/${orgSlug}/events/${event.id}${attrSuffix}`}
                      className="transition-colors hover:text-[var(--brand-primary)] hover:underline"
                    >
                      {event.title}
                    </Link>
                  </h3>

                  {nextShift ? (
                    <p className="mt-1.5 text-sm font-medium text-[var(--brand-ink)]">
                      {formatShiftTimeRange(
                        nextShift.starts_at,
                        nextShift.ends_at,
                        orgTimezone,
                      )}
                      {activeShifts.length > 1 ? (
                        <span className="ml-2 font-normal text-[var(--brand-muted)]">
                          (+{activeShifts.length - 1} more shift
                          {activeShifts.length - 1 === 1 ? "" : "s"})
                        </span>
                      ) : null}
                    </p>
                  ) : null}

                  {event.address_text ? (
                    <p className="mt-1 text-sm text-[var(--brand-muted)]">
                      {event.address_text}
                    </p>
                  ) : event.location_type !== "virtual" ? (
                    <p className="mt-1 text-sm text-[var(--brand-muted)]">
                      Exact address shared after RSVP
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-[var(--brand-muted)]">
                      Virtual event — join link shared after RSVP
                    </p>
                  )}

                  {event.event_tags && event.event_tags.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {event.event_tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            setTagFilter(tag.toLowerCase());
                            setVisibleCount(PAGE_SIZE);
                          }}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                            tagFilter === tag.toLowerCase()
                              ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                              : "border-[var(--brand-border)] bg-[var(--brand-canvas)] text-[var(--brand-primary-hover)] hover:bg-[var(--brand-surface)]"
                          }`}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {moreOccurrences.length > 0 ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSeries((prev) => ({
                            ...prev,
                            [seriesKey]: !prev[seriesKey],
                          }))
                        }
                        className="text-xs font-semibold text-[var(--brand-primary)] underline underline-offset-2 hover:opacity-80"
                      >
                        {isExpanded
                          ? "Hide additional dates"
                          : `+ ${moreOccurrences.length} more date${moreOccurrences.length === 1 ? "" : "s"}`}
                      </button>
                      {isExpanded ? (
                        <ul className="mt-2 space-y-1.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                          {moreOccurrences.map((occ) => {
                            const occShift = occ.shifts.find(
                              (s) => s.status === "active",
                            );
                            return (
                              <li key={occ.id}>
                                <Link
                                  href={`/${orgSlug}/events/${occ.id}${attrSuffix}`}
                                  className="text-xs font-medium text-[var(--brand-ink)] hover:text-[var(--brand-primary)] hover:underline"
                                >
                                  {occShift
                                    ? formatShiftTimeRange(
                                        occShift.starts_at,
                                        occShift.ends_at,
                                        orgTimezone,
                                      )
                                    : occ.title}
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="shrink-0 sm:self-center">
                  <Link
                    href={`/${orgSlug}/events/${event.id}${attrSuffix}`}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full px-5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-92 sm:w-auto"
                    style={{
                      backgroundColor: brandColor,
                      color: headerInk,
                    }}
                  >
                    {waitlistAvailable && allFull ? "Join waitlist" : "Pick a shift"}
                  </Link>
                </div>
              </div>
            </article>
          );
        })
      )}

      {hasMore ? (
        <div className="pt-2 text-center">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--brand-border)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Show more events ({grouped.length - visibleCount} remaining)
          </button>
        </div>
      ) : null}
    </div>
  );
}
