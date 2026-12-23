"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { PublicOrgEventCard } from "@/lib/public-pages";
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
}

const PAGE_SIZE = 10;

export function PublicOrgEventsList({
  orgSlug,
  orgTimezone,
  brandColor,
  headerInk,
  attrSuffix,
  events,
}: PublicOrgEventsListProps) {
  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter(
      (ev) =>
        ev.title.toLowerCase().includes(q) ||
        formatEventTypeLabel(ev.event_type).toLowerCase().includes(q) ||
        (ev.address_text ?? "").toLowerCase().includes(q),
    );
  }, [events, search]);

  const displayed = filtered.slice(0, visibleCount);
  const hasMore = filtered.length > visibleCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
          {filtered.length} Upcoming Event{filtered.length === 1 ? "" : "s"}
        </h2>
        {events.length > 6 ? (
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
              className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm text-[var(--brand-ink)] placeholder:text-[var(--brand-muted)] focus:border-[var(--brand-primary)] focus:outline-none"
            />
          </div>
        ) : null}
      </div>

      {displayed.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--brand-border)] bg-white p-8 text-center text-sm text-[var(--brand-muted)]">
          No upcoming events match &ldquo;{search}&rdquo;.
        </div>
      ) : (
        displayed.map((event) => {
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
                    {activeShifts.length > 0 ? (
                      allFull ? (
                        <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-800">
                          Shift full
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
                </div>

                <div className="shrink-0 sm:self-center">
                  <Link
                    href={`/${orgSlug}/events/${event.id}${attrSuffix}`}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-92 sm:w-auto"
                    style={{
                      backgroundColor: brandColor,
                      color: headerInk,
                    }}
                  >
                    Pick a shift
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
            Show more events ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      ) : null}
    </div>
  );
}
