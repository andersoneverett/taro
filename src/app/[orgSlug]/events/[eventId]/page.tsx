import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PoweredByTaro } from "@/components/brand";
import { PublicRsvpForm } from "@/components/public-rsvp-form";
import { QueryErrorState } from "@/components/query-error-state";
import { getServerEnv } from "@/lib/env";
import { loadPublicEventPageData } from "@/lib/public-pages";
import {
  formatEventTypeLabel,
  formatLocationTypeLabel,
  formatTimezoneLabel,
  getContrastInk,
} from "@/lib/ui/format";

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
  const turnstileSiteKey = getServerEnv().NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const headerInk = getContrastInk(org.brand_color);
  const subInkClass =
    headerInk === "#FFFFFF" ? "text-white/85" : "text-[#1B1426]/80";
  const badgeClass =
    headerInk === "#FFFFFF"
      ? "border-white/25 bg-white/15 text-white"
      : "border-black/15 bg-black/5 text-[#1B1426]";

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header
        className="px-6 py-8 sm:py-10"
        style={{ backgroundColor: org.brand_color, color: headerInk }}
      >
        <div className="mx-auto max-w-5xl">
          <Link
            href={`/${org.slug}`}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase hover:underline ${subInkClass}`}
          >
            ← {org.name}
          </Link>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badgeClass}`}
            >
              {formatEventTypeLabel(event.event_type)}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${badgeClass}`}
            >
              {formatLocationTypeLabel(event.location_type)}
            </span>
            {event.status === "cancelled" ? (
              <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-900">
                Canceled
              </span>
            ) : null}
          </div>

          <h1 className="mt-3 max-w-3xl text-3xl font-bold tracking-tight sm:text-4xl">
            {event.title}
          </h1>
          {event.host_name ? (
            <p className={`mt-2 text-sm ${subInkClass}`}>
              Hosted by <span className="font-semibold">{event.host_name}</span>
            </p>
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
            <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
              <p className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
                Location
              </p>
              {event.location_type !== "virtual" ? (
                <p className="mt-2 text-base font-semibold text-[var(--brand-ink)]">
                  {event.address_public && event.address_text
                    ? event.address_text
                    : "Exact address shared after RSVP"}
                </p>
              ) : (
                <p className="mt-2 text-base font-semibold text-[var(--brand-ink)]">
                  Virtual (join link shared after RSVP)
                </p>
              )}
              {event.location_type === "hybrid" ? (
                <p className="mt-1 text-sm text-[var(--brand-muted)]">
                  Virtual option available — join link shared after RSVP.
                </p>
              ) : null}
              <p className="mt-2 text-xs text-[var(--brand-muted)]">
                Times shown in {formatTimezoneLabel(org.timezone)}
              </p>
            </section>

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
