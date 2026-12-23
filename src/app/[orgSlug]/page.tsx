import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PoweredByTaro } from "@/components/brand";
import { QueryErrorState } from "@/components/query-error-state";
import { SupporterAccessForm } from "@/components/supporter-access-form";
import { loadPublicOrgPageData } from "@/lib/public-pages";
import {
  formatEventTypeLabel,
  formatLocationTypeLabel,
  formatShiftDateChip,
  formatShiftTimeRange,
  formatTimezoneLabel,
  getContrastInk,
} from "@/lib/ui/format";

interface PublicOrgPageProps {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

const ATTRIBUTION_QUERY_KEYS = [
  "ref",
  "src",
  "utm_source",
  "utm_medium",
  "utm_campaign",
] as const;

function buildAttributionQuerySuffix(
  sp: Record<string, string | string[] | undefined>,
): string {
  const qs = new URLSearchParams();
  for (const key of ATTRIBUTION_QUERY_KEYS) {
    const raw = sp[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string" && value.trim() !== "") {
      qs.set(key, value.trim());
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

export async function generateMetadata({
  params,
}: PublicOrgPageProps): Promise<Metadata> {
  const { orgSlug } = await params;
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    return { title: "Not Found" };
  }
  return {
    title: `${data.org.name} — Volunteer Events`,
    description: `Sign up to volunteer with ${data.org.name}.`,
    openGraph: {
      title: `${data.org.name} — Volunteer Events`,
      description: `Browse upcoming volunteer shifts with ${data.org.name}.`,
      type: "website",
    },
  };
}

export default async function PublicOrgPage({
  params,
  searchParams,
}: PublicOrgPageProps) {
  const { orgSlug } = await params;
  const sp = searchParams ? await searchParams : {};
  const attrSuffix = buildAttributionQuerySuffix(sp);
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    notFound();
  }

  const { org, events, queryError } = data;
  const headerInk = getContrastInk(org.brand_color);
  const mutedInkClass =
    headerInk === "#FFFFFF" ? "text-white/85" : "text-[#1B1426]/80";
  const pillClass =
    headerInk === "#FFFFFF"
      ? "border-white/25 bg-white/15 text-white"
      : "border-black/15 bg-black/5 text-[#1B1426]";

  return (
    <div
      className="flex min-h-screen flex-col bg-[var(--brand-canvas)]"
      style={{ ["--org-brand" as string]: org.brand_color }}
    >
      <header
        className="px-6 py-10 sm:py-12"
        style={{ backgroundColor: org.brand_color, color: headerInk }}
      >
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            {org.logo_url ? (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-black/10 bg-white p-1.5 shadow-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={org.logo_url}
                  alt={`${org.name} logo`}
                  className="h-full w-full object-contain"
                />
              </div>
            ) : (
              <div
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/20 text-xl font-bold shadow-sm"
                aria-hidden="true"
              >
                {org.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div>
              <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
                {org.name}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium">
                <span className={`text-sm ${mutedInkClass}`}>
                  Upcoming volunteer events
                </span>
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 ${pillClass}`}
                >
                  {formatTimezoneLabel(org.timezone)}
                </span>
              </div>
            </div>
          </div>

          {org.external_donate_url ? (
            <a
              href={org.external_donate_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] shadow-sm transition-transform hover:-translate-y-0.5"
            >
              Donate ↗
            </a>
          ) : null}
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-10">
        {queryError ? (
          <QueryErrorState
            title="Couldn't load upcoming events"
            description={queryError}
          />
        ) : null}

        {!queryError && events.length > 0 ? (
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-sm font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              {events.length} Upcoming Event{events.length === 1 ? "" : "s"}
            </h2>
          </div>
        ) : null}

        {queryError ? null : events.length === 0 ? (
          <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-12 text-center shadow-sm">
            <div
              className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--brand-surface)] text-xl text-[var(--brand-primary)]"
              aria-hidden="true"
            >
              ✦
            </div>
            <h2 className="text-lg font-bold text-[var(--brand-ink)]">
              No upcoming public events yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--brand-muted)]">
              Check back soon for new volunteer shifts with {org.name}.
            </p>
          </section>
        ) : (
          <div className="space-y-4">
            {events.map((event) => {
              const activeShifts = event.shifts.filter(
                (s) => s.status === "active",
              );
              const nextShift = activeShifts[0];
              const dateChip = nextShift
                ? formatShiftDateChip(nextShift.starts_at, org.timezone)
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
                              {totalRemaining} spot{totalRemaining === 1 ? "" : "s"} left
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
                          href={`/${org.slug}/events/${event.id}${attrSuffix}`}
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
                            org.timezone,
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
                        href={`/${org.slug}/events/${event.id}${attrSuffix}`}
                        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-92 sm:w-auto"
                        style={{
                          backgroundColor: org.brand_color,
                          color: headerInk,
                        }}
                      >
                        Pick a shift
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <section className="mt-10 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Returning Volunteers
          </p>
          <h2 className="mt-1 text-base font-bold text-[var(--brand-ink)]">
            Already volunteered with {org.name}?
          </h2>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Enter your email to receive a one-time link to view your upcoming shifts and volunteer impact.
          </p>
          <SupporterAccessForm
            orgSlug={org.slug}
            orgName={org.name}
            turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ""}
          />
        </section>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white py-5">
        <div className="flex justify-center">
          <PoweredByTaro variant="horizontal" height={24} />
        </div>
      </footer>
    </div>
  );
}
