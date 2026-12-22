import Link from "next/link";
import { PoweredByTaro, TaroLogo, TaroMark } from "@/components/taro-logo";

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
    title: "Friendly reminders",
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
      <header className="border-b border-[var(--brand-border)] bg-white/95">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home" className="rounded-2xl">
            <TaroLogo />
          </Link>
          <Link
            href="/login"
            className="inline-flex min-h-[42px] items-center rounded-full bg-[var(--brand-primary)] px-5 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-[var(--brand-primary-hover)]"
          >
            Organizer Sign In
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 py-10 sm:py-14">
        <section className="relative overflow-hidden rounded-[2rem] border border-[var(--brand-border)] bg-white shadow-sm">
          <div
            className="absolute -top-24 -left-24 h-64 w-64 rounded-full bg-[var(--brand-surface)]"
            aria-hidden="true"
          />
          <div
            className="absolute -right-28 -bottom-32 h-72 w-72 rounded-full bg-[var(--brand-border)]/70"
            aria-hidden="true"
          />

          <div className="relative grid items-center gap-10 p-8 sm:p-12 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <p className="inline-flex items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-surface)] px-3.5 py-1.5 text-xs font-extrabold tracking-wider text-[var(--brand-accent)] uppercase">
                Powered by Taro
              </p>
              <h1 className="mt-5 max-w-2xl text-4xl leading-[1.05] font-extrabold text-[var(--brand-primary-hover)] sm:text-5xl">
                Volunteer events, made friendly.
              </h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-[var(--brand-muted)] sm:text-lg">
                Built for school board, municipal, county, and state
                legislative teams. Publish clean event pages, accept
                accountless RSVPs with calendar invites, and run fast mobile
                check-in on event day.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="inline-flex min-h-[48px] items-center rounded-full bg-[var(--brand-primary)] px-6 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-[var(--brand-primary-hover)]"
                >
                  Organizer Sign In
                </Link>
                <span className="inline-flex min-h-[48px] items-center rounded-full border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-5 text-sm font-bold text-[var(--brand-muted)]">
                  Invite-only workspaces
                </span>
              </div>
            </div>

            <div className="relative mx-auto w-full max-w-sm rounded-[2rem] border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-8 text-center shadow-sm">
              <span className="absolute top-5 left-5 inline-flex rounded-full bg-[var(--brand-surface)] px-3 py-1 text-[11px] font-extrabold tracking-wider text-[var(--brand-accent)] uppercase">
                Pick a shift
              </span>
              <span className="absolute right-5 bottom-5 inline-flex rounded-full bg-[var(--brand-surface)] px-3 py-1 text-[11px] font-extrabold tracking-wider text-[var(--brand-primary)] uppercase">
                You&apos;re in
              </span>
              <TaroMark
                className="mx-auto h-64 w-56"
                title="Taro bubble-tea cup logo"
              />
              <p className="font-display mt-2 text-3xl font-extrabold text-[var(--brand-primary-hover)]">
                Taro
              </p>
              <p className="mt-1 text-sm font-semibold text-[var(--brand-muted)]">
                Publish shifts. Welcome neighbors.
              </p>
            </div>
          </div>

          <div className="relative grid grid-cols-1 gap-4 border-t border-[var(--brand-border)] bg-[var(--brand-canvas)] p-6 sm:grid-cols-2 lg:grid-cols-4">
            {WORKFLOW_STEPS.map((item) => (
              <article
                key={item.step}
                className="rounded-3xl border border-[var(--brand-border)] bg-white p-5 shadow-sm"
              >
                <p className="inline-flex rounded-full bg-[var(--brand-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--brand-accent)]">
                  {item.step}
                </p>
                <h2 className="mt-3 text-base font-extrabold text-[var(--brand-ink)]">
                  {item.title}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--brand-muted)]">
                  {item.detail}
                </p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white py-5 text-center">
        <PoweredByTaro />
        <span className="mt-1 block text-xs text-[var(--brand-muted)]">
          Volunteer event &amp; shift operations
        </span>
      </footer>
    </div>
  );
}
