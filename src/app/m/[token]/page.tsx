import type { Metadata } from "next";
import { ManageRsvpClient } from "@/components/manage-rsvp-client";
import { resolveManageTokenContext } from "@/lib/manage-token";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Manage RSVP — AllPolitics",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

interface ManageTokenPageProps {
  params: Promise<{ token: string }>;
}

export default async function ManageTokenPage({ params }: ManageTokenPageProps) {
  const { token } = await params;
  const ctx = await resolveManageTokenContext(token);

  if (!ctx.ok) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-12">
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
            Link unavailable
          </h1>
          <p className="mt-2 text-sm text-[var(--brand-muted)]">
            This RSVP management link is invalid, revoked, or has expired.
          </p>
        </section>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--brand-canvas)]">
      <header
        className="px-6 py-8 text-white"
        style={{ backgroundColor: ctx.org.brand_color }}
      >
        <div className="mx-auto max-w-3xl">
          <p className="text-xs font-semibold tracking-wider text-white/85 uppercase">
            {ctx.org.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold">{ctx.event.title}</h1>
          <p className="mt-1 text-sm text-white/90">
            Manage RSVP for {ctx.person.first_name}
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="text-sm font-semibold tracking-wider text-[var(--brand-muted)] uppercase">
            Event Location
          </h2>
          {ctx.event.address_text ? (
            <p className="mt-2 text-sm font-medium text-[var(--brand-ink)]">
              Address: {ctx.event.address_text}
            </p>
          ) : null}
          {ctx.event.join_url ? (
            <p className="mt-2 text-sm">
              Virtual link:{" "}
              <a
                href={ctx.event.join_url}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all font-medium text-[var(--brand-primary)] underline"
              >
                {ctx.event.join_url}
              </a>
            </p>
          ) : null}
        </section>

        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-bold text-[var(--brand-ink)]">
            Your Shifts
          </h2>
          <ManageRsvpClient
            token={token}
            orgTimezone={ctx.org.timezone}
            brandColor={ctx.org.brand_color}
            eventStatus={ctx.event.status}
            shifts={ctx.shifts}
            initialRsvps={ctx.rsvps}
          />
        </section>
      </main>
    </div>
  );
}
