import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPublicOrgPageData } from "@/lib/public-pages";

interface PublicOrgPageProps {
  params: Promise<{ orgSlug: string }>;
}

export async function generateMetadata({
  params,
}: PublicOrgPageProps): Promise<Metadata> {
  const { orgSlug } = await params;
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    return { title: "Not Found — AllPolitics" };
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

export default async function PublicOrgPage({ params }: PublicOrgPageProps) {
  const { orgSlug } = await params;
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    notFound();
  }

  const { org, events } = data;

  return (
    <div
      className="min-h-screen bg-[var(--brand-canvas)]"
      style={{ ["--org-brand" as string]: org.brand_color }}
    >
      <header
        className="px-6 py-10 text-white"
        style={{ backgroundColor: org.brand_color }}
      >
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            {org.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={org.logo_url}
                alt={`${org.name} logo`}
                className="h-14 w-14 rounded-xl bg-white object-contain p-1"
              />
            ) : null}
            <div>
              <h1 className="text-3xl font-bold tracking-tight">{org.name}</h1>
              <p className="mt-1 text-sm text-white/90">
                Upcoming volunteer events ({org.timezone})
              </p>
            </div>
          </div>
          {org.external_donate_url ? (
            <a
              href={org.external_donate_url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-[var(--brand-ink)] shadow-sm"
            >
              Donate
            </a>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-6 py-10">
        {events.length === 0 ? (
          <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 text-center">
            <h2 className="text-lg font-semibold text-[var(--brand-ink)]">
              No upcoming public events yet
            </h2>
            <p className="mt-2 text-sm text-[var(--brand-muted)]">
              Check back soon for new volunteer shifts with {org.name}.
            </p>
          </section>
        ) : (
          events.map((event) => {
            const activeShifts = event.shifts.filter(
              (s) => s.status === "active",
            );
            const nextShift = activeShifts[0];
            return (
              <article
                key={event.id}
                className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold tracking-wider text-[var(--brand-accent)] uppercase">
                      {event.event_type} · {event.location_type.replace("_", " ")}
                    </p>
                    <h2 className="mt-1 text-xl font-bold text-[var(--brand-ink)]">
                      <Link
                        href={`/${org.slug}/events/${event.id}`}
                        className="hover:underline"
                      >
                        {event.title}
                      </Link>
                    </h2>
                    {nextShift ? (
                      <p className="mt-1 text-sm text-[var(--brand-muted)]">
                        Next shift:{" "}
                        {new Date(nextShift.starts_at).toLocaleString("en-US", {
                          timeZone: org.timezone,
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                        {activeShifts.length > 1
                          ? ` (+${activeShifts.length - 1} more)`
                          : ""}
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
                    ) : null}
                  </div>
                  <Link
                    href={`/${org.slug}/events/${event.id}`}
                    className="rounded-lg px-4 py-2.5 text-sm font-semibold text-white"
                    style={{ backgroundColor: org.brand_color }}
                  >
                    View &amp; RSVP
                  </Link>
                </div>
              </article>
            );
          })
        )}
      </main>
    </div>
  );
}
