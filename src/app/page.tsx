import Link from "next/link";
import { PoweredByTaro, TaroLogo, TaroMark } from "@/components/taro-logo";

const WORKFLOW = [
  {
    step: "1",
    title: "Publish the event",
    detail:
      "Build one clean page with every shift, capacity limit, and location detail your team needs.",
  },
  {
    step: "2",
    title: "Share one link",
    detail:
      "Neighbors pick a shift and RSVP without creating an account or remembering another password.",
  },
  {
    step: "3",
    title: "Remind automatically",
    detail:
      "Calendar invites plus 24-hour and 2-hour reminders help a signup become a person at the door.",
  },
  {
    step: "4",
    title: "Check in from a phone",
    detail:
      "Mark people attended, add walk-ins, and see the real roster while the event is happening.",
  },
  {
    step: "5",
    title: "Know your pace",
    detail:
      "Exports, people records, field logs, and win-plan pacing show what happened and what still needs filling.",
  },
];

const BUYERS = [
  "School board and municipal races",
  "County and state legislative campaigns",
  "Local parties and Democratic clubs",
  "Issue campaigns and community organizations",
];

const VALUE_POINTS = [
  {
    title: "Less chasing, more organizing",
    detail:
      "Stop rebuilding the same shift list in spreadsheets, texts, and screenshots. Publish once and let the link do the intake.",
  },
  {
    title: "Built for regular folks",
    detail:
      "Your candidate and event lead. Volunteers get a friendly page, a calendar invite, and reminders—not a software project.",
  },
  {
    title: "Campaign-grade without enterprise overhead",
    detail:
      "For teams that need real shift operations but do not have enterprise access, enterprise budget, or a full-time data department.",
  },
];

function ProductMock() {
  return (
    <div className="relative mx-auto w-full max-w-[30rem]">
      <div
        className="absolute -top-10 -right-2 z-10 rotate-3 rounded-full bg-[var(--brand-accent)] px-4 py-2 text-sm font-black text-white shadow-[0_4px_0_var(--brand-ink)] sm:-right-6"
        aria-hidden="true"
      >
        You&apos;re in ✓
      </div>

      <div className="relative overflow-hidden rounded-[2rem] border-2 border-[var(--brand-border)] bg-white text-left shadow-[0_10px_0_rgba(27,20,38,0.35)]">
        <div className="flex items-start justify-between gap-4 bg-[var(--brand-surface)] px-6 py-5">
          <div>
            <p className="text-xs font-black tracking-[0.14em] text-[var(--brand-accent)] uppercase">
              Saturday canvass
            </p>
            <p className="font-display mt-1 text-2xl leading-none font-extrabold text-[var(--brand-primary-hover)]">
              Knock doors with neighbors
            </p>
            <p className="mt-2 text-sm font-bold text-[var(--brand-muted)]">
              10:00 AM · Community center
            </p>
          </div>
          <TaroMark className="h-20 w-[4.3rem] shrink-0" />
        </div>

        <div className="space-y-3 px-6 py-6">
          <div className="rounded-3xl border-2 border-[var(--brand-primary)] bg-[var(--brand-canvas)] p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-black text-[var(--brand-ink)]">
                  Morning shift
                </p>
                <p className="text-sm font-bold text-[var(--brand-muted)]">
                  10:00 AM–1:00 PM
                </p>
              </div>
              <span className="rounded-full bg-[var(--brand-accent)] px-3 py-1 text-xs font-black text-white">
                14 of 20 in
              </span>
            </div>
            <div
              className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--brand-surface)]"
              aria-label="Morning shift is 70 percent full"
            >
              <div className="h-full w-[70%] rounded-full bg-[var(--brand-accent)]" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-3xl border-2 border-[var(--brand-border)] bg-white p-4">
            <div>
              <p className="font-black text-[var(--brand-ink)]">
                Afternoon shift
              </p>
              <p className="text-sm font-bold text-[var(--brand-muted)]">
                1:30–4:30 PM
              </p>
            </div>
            <span className="rounded-full bg-[var(--brand-surface)] px-3 py-1 text-xs font-black text-[var(--brand-primary)]">
              9 of 20 in
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs font-black">
            <span className="rounded-full bg-[var(--brand-surface)] px-2 py-2 text-[var(--brand-primary-hover)]">
              No account
            </span>
            <span className="rounded-full bg-[var(--brand-surface)] px-2 py-2 text-[var(--brand-primary-hover)]">
              Reminders on
            </span>
            <span className="rounded-full bg-[var(--brand-surface)] px-2 py-2 text-[var(--brand-primary-hover)]">
              Check-in ready
            </span>
          </div>

          <p className="pt-1 text-center text-xs font-bold text-[var(--brand-muted)]">
            Example event page
          </p>
        </div>
      </div>

      <div
        className="absolute -bottom-6 -left-2 -rotate-3 rounded-full border-2 border-dashed border-[var(--brand-border)] bg-[var(--brand-primary-hover)] px-4 py-2 text-sm font-black text-[var(--brand-surface)] sm:-left-6"
        aria-hidden="true"
      >
        6 spots left — grab one
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <div
      className="min-h-screen bg-[var(--brand-canvas)] text-[var(--brand-ink)]"
      style={{
        backgroundImage:
          "radial-gradient(var(--brand-border) 1.6px, transparent 1.7px)",
        backgroundSize: "34px 34px",
        backgroundPosition: "8px 8px",
      }}
    >
      <header className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
        <div className="flex items-center justify-between gap-3 rounded-full border-2 border-[var(--brand-border)] bg-white py-2 pr-2 pl-4 shadow-[0_4px_0_var(--brand-border)]">
          <Link href="/" aria-label="taro home" className="rounded-full">
            <TaroLogo
              markClassName="h-10 w-[2.15rem]"
              wordmarkClassName="text-[1.75rem]"
            />
          </Link>

          <nav
            aria-label="Homepage"
            className="hidden items-center gap-1 text-sm font-extrabold text-[var(--brand-muted)] md:flex"
          >
            <a
              href="#how"
              className="rounded-full px-3 py-2 hover:bg-[var(--brand-surface)] hover:text-[var(--brand-primary-hover)]"
            >
              How it works
            </a>
            <a
              href="#who"
              className="rounded-full px-3 py-2 hover:bg-[var(--brand-surface)] hover:text-[var(--brand-primary-hover)]"
            >
              Who it&apos;s for
            </a>
            <a
              href="#why"
              className="rounded-full px-3 py-2 hover:bg-[var(--brand-surface)] hover:text-[var(--brand-primary-hover)]"
            >
              Why taro
            </a>
          </nav>

          <Link
            href="/login"
            className="inline-flex min-h-11 items-center rounded-full bg-[var(--brand-primary)] px-5 text-sm font-black text-white shadow-[0_4px_0_var(--brand-primary-hover)] transition-transform hover:-translate-y-0.5"
          >
            Organizer sign in
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
        <section className="relative mt-6 overflow-hidden rounded-[2.25rem] bg-[var(--brand-primary-hover)] px-6 py-12 text-[var(--brand-canvas)] shadow-[0_8px_0_var(--brand-border)] sm:px-10 sm:py-16 lg:px-14">
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                "radial-gradient(rgba(247,245,250,0.55) 2px, transparent 2.2px)",
              backgroundSize: "30px 30px",
            }}
            aria-hidden="true"
          />
          <div className="relative grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr]">
            <div>
              <p className="inline-flex rounded-full bg-[var(--brand-canvas)] px-4 py-2 text-xs font-black tracking-[0.14em] text-[var(--brand-primary-hover)] uppercase">
                For local &amp; down-ballot campaigns
              </p>
              <h1 className="mt-6 max-w-3xl text-5xl leading-[0.98] font-extrabold tracking-[-0.02em] sm:text-6xl lg:text-7xl">
                Fill the shift.
                <span className="block text-[var(--brand-surface)]">
                  Know who&apos;s actually coming.
                </span>
              </h1>
              <p className="mt-6 max-w-2xl text-lg leading-relaxed font-semibold text-[var(--brand-surface)] sm:text-xl">
                taro turns one shareable event link into RSVPs, reminders,
                mobile check-in, and a roster you can trust—without making
                volunteers create accounts or your team babysit a spreadsheet.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <Link
                  href="/login"
                  className="inline-flex min-h-[52px] items-center rounded-full bg-[var(--brand-canvas)] px-7 text-base font-black text-[var(--brand-primary-hover)] shadow-[0_5px_0_var(--brand-border)] transition-transform hover:-translate-y-0.5"
                >
                  Sign in to your workspace
                </Link>
                <a
                  href="#how"
                  className="inline-flex min-h-[52px] items-center rounded-full bg-[var(--brand-accent)] px-7 text-base font-black text-white shadow-[0_5px_0_var(--brand-ink)] transition-transform hover:-translate-y-0.5"
                >
                  See how it works ↓
                </a>
              </div>

              <ul className="mt-8 flex flex-wrap gap-2 text-sm font-extrabold text-[var(--brand-surface)]">
                {[
                  "Accountless RSVPs",
                  "24h + 2h reminders",
                  "Mobile check-in",
                  "CSV exports",
                ].map((item) => (
                  <li
                    key={item}
                    className="rounded-full border-2 border-dashed border-[var(--brand-border)]/70 px-3.5 py-1.5"
                  >
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-5 text-sm font-bold text-[var(--brand-surface)]">
                Workspaces are invite-only. Volunteers never need an account.
              </p>
            </div>

            <ProductMock />
          </div>
        </section>

        <section className="mt-14 grid gap-5 md:grid-cols-3">
          {VALUE_POINTS.map((point) => (
            <article
              key={point.title}
              className="rounded-[1.75rem] border-2 border-[var(--brand-border)] bg-white p-7 shadow-[0_6px_0_var(--brand-border)]"
            >
              <h2 className="text-2xl leading-tight font-extrabold text-[var(--brand-primary-hover)]">
                {point.title}
              </h2>
              <p className="mt-3 leading-relaxed font-semibold text-[var(--brand-muted)]">
                {point.detail}
              </p>
            </article>
          ))}
        </section>

        <section id="how" className="scroll-mt-8 pt-20">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm font-black tracking-[0.14em] text-[var(--brand-accent)] uppercase">
                How it works
              </p>
              <h2 className="mt-2 max-w-2xl text-4xl leading-tight font-extrabold text-[var(--brand-primary-hover)] sm:text-5xl">
                From “can you make it?” to a checked-in volunteer.
              </h2>
            </div>
            <p className="max-w-md text-lg leading-relaxed font-semibold text-[var(--brand-muted)]">
              One workflow for the whole life of a shift—not five disconnected
              tools and a group text.
            </p>
          </div>

          <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {WORKFLOW.map((item) => (
              <li
                key={item.step}
                className="rounded-[1.75rem] border-2 border-[var(--brand-border)] bg-white p-6 shadow-[0_6px_0_var(--brand-border)]"
              >
                <span className="inline-flex h-10 w-10 -rotate-3 items-center justify-center rounded-2xl bg-[var(--brand-accent)] font-display text-lg font-extrabold text-white shadow-[0_4px_0_var(--brand-ink)]">
                  {item.step}
                </span>
                <h3 className="mt-5 text-xl leading-tight font-extrabold text-[var(--brand-primary-hover)]">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed font-semibold text-[var(--brand-muted)]">
                  {item.detail}
                </p>
              </li>
            ))}
          </ol>
        </section>

        <section
          id="who"
          className="mt-20 grid scroll-mt-8 overflow-hidden rounded-[2.25rem] border-2 border-[var(--brand-border)] bg-white shadow-[0_8px_0_var(--brand-border)] lg:grid-cols-2"
        >
          <div className="p-8 sm:p-12">
            <p className="text-sm font-black tracking-[0.14em] text-[var(--brand-accent)] uppercase">
              Who it&apos;s for
            </p>
            <h2 className="mt-3 text-4xl leading-tight font-extrabold text-[var(--brand-primary-hover)] sm:text-5xl">
              The races that run after work.
            </h2>
            <p className="mt-5 text-lg leading-relaxed font-semibold text-[var(--brand-muted)]">
              If your field program depends on neighbors, parents, students,
              and first-time volunteers showing up on time, taro was built for
              your scale—and your budget reality.
            </p>
            <ul className="mt-7 space-y-3">
              {BUYERS.map((buyer) => (
                <li
                  key={buyer}
                  className="flex items-center gap-3 font-extrabold text-[var(--brand-ink)]"
                >
                  <span
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--brand-surface)] text-[var(--brand-accent)]"
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  {buyer}
                </li>
              ))}
            </ul>
          </div>

          <div className="relative flex min-h-[26rem] flex-col items-center justify-center overflow-hidden bg-[var(--brand-primary-hover)] p-10 text-center">
            <div
              className="pointer-events-none absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  "radial-gradient(rgba(247,245,250,0.55) 2px, transparent 2.2px)",
                backgroundSize: "28px 28px",
              }}
              aria-hidden="true"
            />
            <TaroMark
              className="relative h-64 w-[13.7rem] drop-shadow-[0_12px_0_rgba(27,20,38,0.35)] sm:h-72 sm:w-[15.4rem]"
              title="taro bubble-tea cup"
            />
            <p className="font-display relative mt-2 text-5xl font-extrabold lowercase text-[var(--brand-canvas)]">
              taro
            </p>
            <p className="relative mt-3 max-w-sm font-bold text-[var(--brand-surface)]">
              Tell a neighbor. Fill the shift.
            </p>
          </div>
        </section>

        <section id="why" className="scroll-mt-8 pt-20">
          <p className="text-sm font-black tracking-[0.14em] text-[var(--brand-accent)] uppercase">
            Why pay for it
          </p>
          <h2 className="mt-2 max-w-3xl text-4xl leading-tight font-extrabold text-[var(--brand-primary-hover)] sm:text-5xl">
            Because empty shifts cost more than software.
          </h2>

          <div className="mt-8 grid gap-5 lg:grid-cols-3">
            <article className="rounded-[1.75rem] border-2 border-[var(--brand-border)] bg-[var(--brand-surface)] p-7">
              <h3 className="text-2xl font-extrabold text-[var(--brand-primary-hover)]">
                The spreadsheet way
              </h3>
              <ul className="mt-4 space-y-3 font-semibold text-[var(--brand-muted)]">
                <li>Manual reminders and stale rosters</li>
                <li>No live view of who is coming</li>
                <li>Check-in becomes another cleanup project</li>
              </ul>
            </article>

            <article className="rounded-[1.75rem] border-2 border-[var(--brand-border)] bg-[var(--brand-surface)] p-7">
              <h3 className="text-2xl font-extrabold text-[var(--brand-primary-hover)]">
                The enterprise way
              </h3>
              <ul className="mt-4 space-y-3 font-semibold text-[var(--brand-muted)]">
                <li>Access and pricing built for bigger operations</li>
                <li>More system than a local race can staff</li>
                <li>Volunteers still need a simple front door</li>
              </ul>
            </article>

            <article className="rounded-[1.75rem] bg-[var(--brand-primary)] p-7 text-white shadow-[0_8px_0_var(--brand-primary-hover)]">
              <div className="flex items-center justify-between gap-4">
                <h3 className="text-2xl font-extrabold">The taro way</h3>
                <TaroMark className="h-14 w-12 shrink-0" />
              </div>
              <ul className="mt-4 space-y-3 font-semibold text-[var(--brand-surface)]">
                <li>One link from publish to check-in</li>
                <li>Reminders and rosters handled for you</li>
                <li>Pace and exports when it is time to decide</li>
              </ul>
            </article>
          </div>
        </section>

        <section className="relative mt-20 overflow-hidden rounded-[2.25rem] bg-[var(--brand-primary-hover)] px-6 py-12 text-center text-[var(--brand-canvas)] shadow-[0_8px_0_var(--brand-border)] sm:px-10 sm:py-16">
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                "radial-gradient(rgba(247,245,250,0.55) 2px, transparent 2.2px)",
              backgroundSize: "30px 30px",
            }}
            aria-hidden="true"
          />
          <div className="relative mx-auto max-w-3xl">
            <TaroMark className="mx-auto h-28 w-24" />
            <h2 className="mt-4 text-4xl leading-tight font-extrabold sm:text-6xl">
              Your next shift should not depend on a spreadsheet.
            </h2>
            <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed font-semibold text-[var(--brand-surface)]">
              Publish the event. Share the link. Watch the roster fill—and know
              who to expect when it matters.
            </p>
            <Link
              href="/login"
              className="mt-8 inline-flex min-h-[52px] items-center rounded-full bg-[var(--brand-canvas)] px-8 text-base font-black text-[var(--brand-primary-hover)] shadow-[0_5px_0_var(--brand-border)] transition-transform hover:-translate-y-0.5"
            >
              Organizer sign in
            </Link>
            <p className="mt-4 text-sm font-bold text-[var(--brand-surface)]">
              Invite-only organizer workspaces
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t-2 border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-5 px-6 py-8 text-center sm:flex-row sm:text-left">
          <Link href="/" aria-label="taro home" className="rounded-full">
            <TaroLogo
              markClassName="h-9 w-[1.93rem]"
              wordmarkClassName="text-2xl"
            />
          </Link>
          <p className="text-sm font-bold text-[var(--brand-muted)]">
            Volunteer events and shifts for local campaigns.
          </p>
          <PoweredByTaro />
        </div>
      </footer>
    </div>
  );
}
