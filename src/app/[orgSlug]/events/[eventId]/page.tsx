import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicRsvpForm } from "@/components/public-rsvp-form";
import { getServerEnv } from "@/lib/env";
import { loadPublicEventPageData } from "@/lib/public-pages";

interface PublicEventPageProps {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function generateMetadata({
  params,
}: PublicEventPageProps): Promise<Metadata> {
  const { orgSlug, eventId } = await params;
  const data = await loadPublicEventPageData(orgSlug, eventId);
  if (!data) {
    return { title: "Event Not Found — AllPolitics" };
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

  const { org, event, shifts } = data;
  const turnstileSiteKey = getServerEnv().NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  return (
    <div className="min-h-screen bg-[var(--brand-canvas)]">
      <header
        className="px-6 py-8 text-white"
        style={{ backgroundColor: org.brand_color }}
      >
        <div className="mx-auto max-w-3xl">
          <Link
            href={`/${org.slug}`}
            className="text-xs font-semibold tracking-wider text-white/85 uppercase hover:underline"
          >
            ← {org.name}
          </Link>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">
            {event.title}
          </h1>
          <p className="mt-1 text-sm text-white/90">
            {event.event_type} · {event.location_type.replace("_", " ")}
            {event.host_name ? ` · Hosted by ${event.host_name}` : ""}
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
        {event.status === "cancelled" ? (
          <div
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 p-6 text-red-900"
          >
            <h2 className="text-lg font-bold">This event has been cancelled</h2>
            <p className="mt-1 text-sm">
              Thank you for your interest. RSVPs are closed for this event.
            </p>
          </div>
        ) : null}

        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-sm font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
            Details
          </h2>
          {event.location_type !== "virtual" ? (
            <p className="mt-3 text-sm font-medium text-[var(--brand-ink)]">
              Location:{" "}
              {event.address_public && event.address_text
                ? event.address_text
                : "Exact address shared after RSVP"}
            </p>
          ) : (
            <p className="mt-3 text-sm font-medium text-[var(--brand-ink)]">
              Location: Virtual (join link shared after RSVP)
            </p>
          )}
          {event.description_html ? (
            <div
              className="prose prose-sm mt-4 max-w-none text-[var(--brand-ink)]"
              dangerouslySetInnerHTML={{ __html: event.description_html }}
            />
          ) : null}
        </section>

        {event.status === "published" ? (
          <PublicRsvpForm
            orgSlug={org.slug}
            eventId={event.id}
            brandColor={org.brand_color}
            orgTimezone={org.timezone}
            turnstileSiteKey={turnstileSiteKey}
            shifts={shifts}
          />
        ) : null}
      </main>
    </div>
  );
}
