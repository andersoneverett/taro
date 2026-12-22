import Link from "next/link";

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Publish shifts",
    detail:
      "Create multi-shift events with capacity limits, privacy controls, and DST-safe duplication.",
  },
  {
    step: "02",
    title: "Accountless RSVPs",
    detail:
      "Volunteers sign up in seconds with no password—receiving calendar invites and a private manage link.",
  },
  {
    step: "03",
    title: "Automated reminders",
    detail:
      "Durable outbox delivery sends 24h and 2h shift reminders with one-click unsubscribe protection.",
  },
  {
    step: "04",
    title: "Mobile check-in & CSV",
    detail:
      "Mark attendance, handle walk-ins on a phone, and export formula-neutralized rosters cleanly.",
  },
];

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-2.5">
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
          <Link
            href="/login"
            className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--brand-primary-hover)]"
          >
            Organizer Sign In
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-12 sm:py-16">
        <section className="overflow-hidden rounded-3xl border border-[var(--brand-border)] bg-white shadow-sm">
          <div className="h-1.5 bg-[var(--brand-primary)]" aria-hidden="true" />
          <div className="p-8 sm:p-12">
            <p className="inline-flex items-center rounded-full bg-[var(--brand-surface)] px-3 py-1 text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
              Campaign Operations Platform
            </p>
            <h1 className="mt-4 max-w-2xl text-3xl font-bold tracking-tight text-[var(--brand-ink)] sm:text-4xl">
              Reliable volunteer events and shift check-in for local campaigns.
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-[var(--brand-muted)]">
              Built for school board, municipal, county, and state legislative
              teams. Publish clean event pages, accept accountless RSVPs with
              calendar invites, and run fast mobile check-in on event day.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href="/login"
                className="inline-flex min-h-[46px] items-center rounded-xl bg-[var(--brand-primary)] px-6 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--brand-primary-hover)]"
              >
                Organizer Sign In
              </Link>
              <span className="inline-flex min-h-[46px] items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 text-sm font-medium text-[var(--brand-muted)]">
                Invite-only workspaces
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 divide-y divide-[var(--brand-border)] border-t border-[var(--brand-border)] bg-[var(--brand-canvas)] sm:grid-cols-2 sm:divide-x lg:grid-cols-4 lg:divide-y-0">
            {WORKFLOW_STEPS.map((item) => (
              <div key={item.step} className="p-6">
                <p className="font-mono text-xs font-bold text-[var(--brand-accent)]">
                  {item.step}
                </p>
                <h2 className="mt-2 text-sm font-bold text-[var(--brand-ink)]">
                  {item.title}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--brand-muted)]">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white py-6 text-center text-xs text-[var(--brand-muted)]">
        AllPolitics · Volunteer event &amp; shift operations
      </footer>
    </div>
  );
}
