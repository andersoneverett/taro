import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PoweredByTaro, TaroLogo } from "@/components/brand";
import { PublicEventShareStrip } from "@/components/public-event-share-strip";
import { PublicRsvpForm } from "@/components/public-rsvp-form";
import { QueryErrorState } from "@/components/query-error-state";
import { getServerEnv } from "@/lib/env";
import { loadPublicEventPageData } from "@/lib/public-pages";
import {
  formatEventTypeLabel,
  formatLocationTypeLabel,
  formatShiftTimeRange,
  formatTimezoneLabel,
  getContrastInk,
} from "@/lib/ui/format";
import {
  ACCESSIBILITY_FLAG_LABELS,
  type AccessibilityFlag,
} from "@/lib/validation/event";

interface PublicEventPageProps {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function generateMetadata({
  params,
}: PublicEventPageProps): Promise<Metadata> {
  const { orgSlug, eventId } = await params;
  const data = await loadPublicEventPageData(orgSlug, eventId);
  if (!data) {
    return { title: "Event Not Found" };
  }
  return {
    title: `${data.event.title} — ${data.org.name}`,
    description: `Volunteer event hosted by ${data.org.name}.`,
    ...(data.event.visibility === "unlisted"
      ? { robots: { index: false, follow: false } }
      : {}),
    openGraph: {
      title: `${data.event.title} — ${data.org.name}`,
      description: `Join ${data.org.name} for ${data.event.title}.`,
      type: "website",
    },
  };
}

export default async function PublicEventPage({
  params,
}: PublicEventPageProps) {
  const { orgSlug, eventId } = await params;
  const data = await loadPublicEventPageData(orgSlug, eventId);
  if (!data) {
    notFound();
  }

  const { org, event, shifts, queryError } = data;
  const env = getServerEnv();
  const turnstileSiteKey = env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const baseUrl = env.APP_BASE_URL.replace(/\/+$/, "");
  const publicEventUrl = `${baseUrl}/${encodeURIComponent(org.slug)}/events/${encodeURIComponent(event.id)}`;

  const headerInk = getContrastInk(org.brand_color);
  const subInkClass =
    headerInk === "#FFFFFF" ? "text-white/85" : "text-[#1B1426]/80";
  const badgeClass =
    headerInk === "#FFFFFF"
      ? "border-white/25 bg-white/15 text-white"
      : "border-black/15 bg-black/5 text-[#1B1426]";

  const activeShifts = shifts.filter((s) => s.status === "active");
  const nextShift = activeShifts[0] ?? shifts[0] ?? null;
  const hasPublicMapAddress =
    event.location_type !== "virtual" &&
    Boolean(event.address_public && event.address_text);
  const mapsHref = hasPublicMapAddress
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.address_text!)}`
    : null;
  const safeDonateUrl =
    org.external_donate_url && org.external_donate_url.startsWith("https://")
      ? org.external_donate_url
      : null;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <div className="border-b border-[var(--brand-border)] bg-white px-6 py-2">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
          <Link href="/" aria-label="Taro home" className="inline-flex items-center">
            <TaroLogo variant="horizontal" height={24} />
          </Link>
          <Link
            href="/me"
            className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          >
            Volunteer Portal →
          </Link>
        </div>
      </div>

      <header
        className="px-6 py-5"
        style={{ backgroundColor: org.brand_color, color: headerInk }}
      >
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4">
          <Link
            href={`/${org.slug}`}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase hover:underline ${subInkClass}`}
          >
            ← {org.name}
          </Link>
          {safeDonateUrl ? (
            <a
              href={safeDonateUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[38px] items-center rounded-full bg-white px-4 text-xs font-bold text-[var(--brand-ink)] shadow-sm transition-transform hover:-translate-y-0.5"
            >
              Donate ↗
            </a>
          ) : null}
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-8 sm:py-10">
        {event.status === "cancelled" ? (
          <div
            role="alert"
            className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-6 text-red-900 shadow-sm"
          >
            <h2 className="text-lg font-bold">This event has been canceled</h2>
            <p className="mt-1 text-sm leading-relaxed">
              Thank you for your interest. RSVPs are closed for this event.
            </p>
            <Link
              href={`/${org.slug}`}
              className="mt-4 inline-flex items-center text-sm font-semibold text-red-900 underline"
            >
              Browse other events from {org.name} →
            </Link>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div
            className={`space-y-6 ${
              event.status === "published" ? "lg:col-span-7" : "lg:col-span-12"
            }`}
          >
            {/* 16:9 Hero Image or Branded Fallback Banner */}
            <div className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
              {event.hero_image_url ? (
                <div className="aspect-video w-full bg-[var(--brand-surface)]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={event.hero_image_url}
                    alt={`${event.title} event banner`}
                    className="h-full w-full object-cover"
                  />
                </div>
              ) : (
                <div
                  className="relative flex aspect-video w-full flex-col justify-end overflow-hidden p-6 sm:p-8"
                  style={{ backgroundColor: org.brand_color, color: headerInk }}
                >
                  <div
                    className="pointer-events-none absolute inset-0 opacity-20"
                    style={{
                      backgroundImage:
                        "radial-gradient(currentColor 1.8px, transparent 2px)",
                      backgroundSize: "24px 24px",
                    }}
                    aria-hidden="true"
                  />
                  <div className="relative flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${badgeClass}`}
                    >
                      {formatEventTypeLabel(event.event_type)}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium ${badgeClass}`}
                    >
                      {formatLocationTypeLabel(event.location_type)}
                    </span>
                  </div>
                </div>
              )}

              <div className="p-6">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center rounded-full bg-[var(--brand-surface)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand-primary)]">
                    {formatEventTypeLabel(event.event_type)}
                  </span>
                  <span className="inline-flex items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2.5 py-0.5 text-xs font-medium text-[var(--brand-muted)]">
                    {formatLocationTypeLabel(event.location_type)}
                  </span>
                  {event.status === "cancelled" ? (
                    <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-900">
                      Canceled
                    </span>
                  ) : null}
                </div>

                <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--brand-ink)] sm:text-4xl">
                  {event.title}
                </h1>
                {event.host_name ? (
                  <p className="mt-2 text-sm text-[var(--brand-muted)]">
                    Hosted by{" "}
                    <span className="font-semibold text-[var(--brand-ink)]">
                      {event.host_name}
                    </span>
                  </p>
                ) : null}

                {/* Filterable Event Tags (Tightening #1) */}
                {event.event_tags.length > 0 ? (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {event.event_tags.map((tag) => (
                      <Link
                        key={tag}
                        href={`/${org.slug}?tag=${encodeURIComponent(tag)}`}
                        className="inline-flex items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 py-1 text-xs font-semibold text-[var(--brand-primary-hover)] hover:border-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
                      >
                        #{tag}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {/* 4-button Share Strip */}
            <PublicEventShareStrip title={event.title} eventUrl={publicEventUrl} />

            {/* Prominent Time & Location Blocks */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
                  Time
                </p>
                {nextShift ? (
                  <p className="mt-2 text-base font-bold text-[var(--brand-ink)]">
                    {formatShiftTimeRange(
                      nextShift.starts_at,
                      nextShift.ends_at,
                      org.timezone,
                    )}
                  </p>
                ) : (
                  <p className="mt-2 text-base font-bold text-[var(--brand-ink)]">
                    See available shifts
                  </p>
                )}
                <p className="mt-1.5 text-xs text-[var(--brand-muted)]">
                  {activeShifts.length > 1
                    ? `${activeShifts.length} shifts available · `
                    : ""}
                  {formatTimezoneLabel(org.timezone)}
                </p>
              </div>

              <div className="rounded-2xl border border-[var(--brand-border)] bg-white p-5 shadow-sm">
                <p className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
                  Location
                </p>
                {event.location_type !== "virtual" ? (
                  <p className="mt-2 text-base font-bold text-[var(--brand-ink)]">
                    {event.address_public && event.address_text
                      ? event.address_text
                      : "Exact address shared after RSVP"}
                  </p>
                ) : (
                  <p className="mt-2 text-base font-bold text-[var(--brand-ink)]">
                    Virtual event
                  </p>
                )}
                {event.location_type === "virtual" ||
                event.location_type === "hybrid" ? (
                  <p className="mt-1 text-xs text-[var(--brand-muted)]">
                    Join link shared after RSVP.
                  </p>
                ) : null}
                {mapsHref ? (
                  <a
                    href={mapsHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-3 inline-flex min-h-[34px] items-center rounded-full border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-xs font-semibold text-[var(--brand-primary-hover)] hover:bg-[var(--brand-surface)]"
                  >
                    Open in Maps ↗
                  </a>
                ) : null}
              </div>
            </section>

            {/* Accessibility Checklist & Note */}
            {event.accessibility_flags.length > 0 || event.accessibility_note ? (
              <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
                <h2 className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  Accessibility
                </h2>
                {event.accessibility_flags.length > 0 ? (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {event.accessibility_flags.map((flag) => {
                      const label =
                        ACCESSIBILITY_FLAG_LABELS[flag as AccessibilityFlag] ??
                        flag.replaceAll("_", " ");
                      return (
                        <li
                          key={flag}
                          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-950"
                        >
                          <span aria-hidden="true">✓</span>
                          {label}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {event.accessibility_note ? (
                  <p className="mt-3 text-sm leading-relaxed text-[var(--brand-muted)]">
                    {event.accessibility_note}
                  </p>
                ) : null}
              </section>
            ) : null}

            {/* Description */}
            {event.description_html ? (
              <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
                <h2 className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                  About This Event
                </h2>
                <div
                  className="prose-event mt-4"
                  dangerouslySetInnerHTML={{ __html: event.description_html }}
                />
              </section>
            ) : null}
          </div>

          {event.status === "published" ? (
            <div className="lg:col-span-5">
              <div className="lg:sticky lg:top-6">
                {queryError ? (
                  <QueryErrorState
                    title="Couldn't load available shifts"
                    description={queryError}
                  />
                ) : (
                  <PublicRsvpForm
                    orgSlug={org.slug}
                    eventId={event.id}
                    brandColor={org.brand_color}
                    orgTimezone={org.timezone}
                    turnstileSiteKey={turnstileSiteKey}
                    shifts={shifts}
                    isDemo={Boolean(org.is_demo)}
                  />
                )}
              </div>
            </div>
          ) : null}
        </div>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white py-5">
        <div className="flex justify-center">
          <PoweredByTaro variant="horizontal" height={24} />
        </div>
      </footer>
    </div>
  );
}
