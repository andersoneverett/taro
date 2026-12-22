import type { Metadata } from "next";
import { ManageRsvpClient } from "@/components/manage-rsvp-client";
import { resolveManageTokenContext } from "@/lib/manage-token";
import { getContrastInk } from "@/lib/ui/format";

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
      <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--brand-canvas)] px-6 py-12">
        <div className="mb-5 flex items-center gap-2.5">
          <span
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--brand-primary)] text-sm font-bold text-white shadow-sm"
            aria-hidden="true"
          >
            A
          </span>
          <span className="text-lg font-bold tracking-tight text-[var(--brand-ink)]">
            AllPolitics
          </span>
        </div>
        <section className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-8 text-center">
            <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Manage Link
            </p>
            <h1 className="mt-2 text-2xl font-bold text-[var(--brand-ink)]">
              Link unavailable
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--brand-muted)]">
              This RSVP management link is invalid, has been revoked, or has
              expired (links expire 72 hours after the event&apos;s final shift).
            </p>
          </div>
        </section>
      </main>
    );
  }

  const headerInk = getContrastInk(ctx.org.brand_color);
  const subInkClass =
    headerInk === "#FFFFFF" ? "text-white/85" : "text-[#1B1426]/80";

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header
        className="px-6 py-8 sm:py-10"
        style={{ backgroundColor: ctx.org.brand_color, color: headerInk }}
      >
        <div className="mx-auto max-w-3xl">
          <p className={`text-xs font-bold tracking-wider uppercase ${subInkClass}`}>
            {ctx.org.name}
          </p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
            {ctx.event.title}
          </h1>
          <p className={`mt-1 text-sm ${subInkClass}`}>
            Managing RSVP for{" "}
            <span className="font-semibold">{ctx.person.first_name}</span>
          </p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-6 py-8">
        {ctx.event.status === "cancelled" ? (
          <div
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-900 shadow-sm"
          >
            <p className="font-bold">This event has been cancelled.</p>
            <p className="mt-1">Upcoming shifts are no longer active.</p>
          </div>
        ) : null}

        {(ctx.event.address_text || ctx.event.join_url) ? (
          <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
            <h2 className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
              Event Location &amp; Access
            </h2>
            <div className="mt-3 space-y-3">
              {ctx.event.address_text ? (
                <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                  <p className="text-xs font-semibold text-[var(--brand-muted)] uppercase">
                    Street Address
                  </p>
                  <p className="mt-1 text-sm font-semibold text-[var(--brand-ink)]">
                    {ctx.event.address_text}
                  </p>
                </div>
              ) : null}
              {ctx.event.join_url ? (
                <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                  <p className="text-xs font-semibold text-[var(--brand-muted)] uppercase">
                    Virtual Join Link
                  </p>
                  <a
                    href={ctx.event.join_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-block break-all text-sm font-semibold text-[var(--brand-primary)] underline"
                  >
                    {ctx.event.join_url}
                  </a>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
          <div className="mb-4">
            <h2 className="text-lg font-bold text-[var(--brand-ink)]">
              Your Shifts
            </h2>
            <p className="text-xs text-[var(--brand-muted)]">
              Select the shifts you plan to attend, or cancel a single shift.
              Times shown in {ctx.org.timezone}.
            </p>
          </div>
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
