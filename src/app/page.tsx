import Link from "next/link";
import { TaroLogo, TaroMark } from "@/components/brand";
import { HomeDemoChooser } from "@/components/home-demo-chooser";

const WORKFLOW = [
  {
    step: "1",
    title: "Publish recurring events",
    detail:
      "Build one clean page with shifts, capacity limits, automatic waitlists, accessibility details, and location privacy.",
  },
  {
    step: "2",
    title: "Share one link or QR",
    detail:
      "Volunteers pick a shift and RSVP without an account—and every volunteer gets a personal share kit to invite neighbors.",
  },
  {
    step: "3",
    title: "Remind automatically",
    detail:
      "Custom email templates, calendar invites, and 24-hour + 2-hour email reminders turn signups into volunteers at the door.",
  },
  {
    step: "4",
    title: "Host check-in & follow up",
    detail:
      "Share private host check-in links with walk-in tracking, run calling sessions, and manage your organizer follow-up queue.",
  },
  {
    step: "5",
    title: "Know your pace",
    detail:
      "Goal pacing, saved lists, email updates, and clean CSV exports show what happened and what still needs filling.",
  },
];

const BUYERS = [
  "City council and school board races",
  "County and state legislative campaigns",
  "Local parties and neighborhood Democratic clubs",
  "Issue campaigns and community organizations",
];

const VALUE_POINTS = [
  {
    title: "Events, calling, and neighbor directory in one place",
    detail:
      "Publish shifts, run volunteer and fundraising calls, customize reminder emails and weekly digests, and keep neighbor records organized without stitching five tools together.",
  },
  {
    title: "Built for regular folks",
    detail:
      "Designed for candidates, event leads, and first-time organizers. Volunteers get a friendly RSVP page, calendar invite, email reminders, and an optional volunteer portal—never a software project.",
  },
  {
    title: "Campaign-grade without enterprise overhead",
    detail:
      "For teams that need real shift operations, outreach notes, and goal pacing without enterprise contracts or a full-time data department.",
  },
];

function ProductMock() {
  return (
    <Link
      href="/maple-valley-neighbors"
      className="group relative mx-auto block w-full max-w-[30rem] focus-visible:outline-none"
      aria-label="Explore the live Maple Valley Neighbors demo event page"
    >
      <div
        className="absolute -top-10 -right-2 z-10 rotate-3 rounded-full bg-[var(--brand-accent)] px-4 py-2 text-sm font-extrabold text-white shadow-[0_4px_0_var(--brand-ink)] sm:-right-6"
        aria-hidden="true"
      >
        You&apos;re in ✓
      </div>

      <div className="relative overflow-hidden rounded-[2rem] border-2 border-[var(--brand-border)] bg-white text-left shadow-[0_10px_0_rgba(27,20,38,0.35)] transition-transform group-hover:-translate-y-1">
        <div className="flex items-start justify-between gap-4 bg-[var(--brand-surface)] px-6 py-5">
          <div>
            <p className="text-xs font-extrabold tracking-[0.14em] text-[var(--brand-accent)] uppercase">
              Saturday canvass
            </p>
            <p className="font-display mt-1 text-2xl leading-none font-extrabold text-[var(--brand-primary-hover)]">
              Knock doors with neighbors
            </p>
            <p className="mt-2 text-sm font-bold text-[var(--brand-muted)]">
              10:00 AM · Maple Valley Neighbors
            </p>
          </div>
          <TaroMark height={80} className="shrink-0" decorative />
        </div>

        <div className="space-y-3 px-6 pt-6 pb-9">
          <div className="rounded-3xl border-2 border-[var(--brand-primary)] bg-[var(--brand-canvas)] p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-extrabold text-[var(--brand-ink)]">
                  Morning shift
                </p>
                <p className="text-sm font-bold text-[var(--brand-muted)]">
                  10:00 AM–1:00 PM
                </p>
              </div>
              <span className="rounded-full bg-[var(--brand-accent)] px-3 py-1 text-xs font-extrabold text-white">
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
              <p className="font-extrabold text-[var(--brand-ink)]">
                Afternoon shift
              </p>
              <p className="text-sm font-bold text-[var(--brand-muted)]">
                1:30–4:30 PM
              </p>
            </div>
            <span className="rounded-full bg-[var(--brand-surface)] px-3 py-1 text-xs font-extrabold text-[var(--brand-primary)]">
              9 of 20 in
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs font-extrabold">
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

          <p className="pt-1 text-center text-xs font-extrabold text-[var(--brand-primary)] group-hover:underline">
            Explore live demo event page →
          </p>
        </div>
      </div>

      <div
        className="absolute -bottom-6 -left-2 -rotate-3 rounded-full border-2 border-dashed border-[var(--brand-border)] bg-[var(--brand-primary-hover)] px-4 py-2 text-sm font-extrabold text-[var(--brand-surface)] sm:-left-6"
        aria-hidden="true"
      >
        6 spots left — grab one
      </div>
    </Link>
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
      <header className="sticky top-0 z-30 border-b border-[var(--brand-border)] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <Link href="/" aria-label="Taro home" className="rounded-full">
            <TaroLogo variant="horizontal" height={34} priority />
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
              href="#beta"
              className="rounded-full px-3 py-2 hover:bg-[var(--brand-surface)] hover:text-[var(--brand-primary-hover)]"
            >
              Open beta
            </a>
            <Link
              href="/docs"
              className="rounded-full px-3 py-2 hover:bg-[var(--brand-surface)] hover:text-[var(--brand-primary-hover)]"
            >
              Docs
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className="inline-flex min-h-10 items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-sm font-bold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Sign in
            </Link>
            <Link
              href="/get-started"
              className="inline-flex min-h-10 items-center rounded-full bg-[var(--brand-primary)] px-4 text-sm font-extrabold text-white shadow-sm hover:bg-[var(--brand-primary-hover)]"
            >
              Get started free
            </Link>
          </div>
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
              <p className="inline-flex rounded-full bg-[var(--brand-canvas)] px-4 py-2 text-xs font-extrabold tracking-[0.14em] text-[var(--brand-primary-hover)] uppercase">
                For local &amp; down-ballot campaigns
              </p>
              <h1 className="mt-6 max-w-3xl text-5xl leading-[0.98] font-extrabold tracking-[-0.02em] sm:text-6xl lg:text-7xl">
                Fill the shift.
                <span className="block text-[var(--brand-surface)]">
                  Know who&apos;s actually coming.
                </span>
              </h1>
              <p className="mt-6 max-w-2xl text-lg leading-relaxed font-semibold text-[var(--brand-surface)] sm:text-xl">
                Taro turns one shareable event link into RSVPs, email reminders,
                mobile check-in, a neighbor directory, and calling sessions—without
                making volunteers create accounts or your team babysit a
                spreadsheet.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <Link
                  href="/get-started"
                  className="inline-flex min-h-[52px] items-center rounded-full bg-[var(--brand-canvas)] px-7 text-base font-extrabold text-[var(--brand-primary-hover)] shadow-[0_5px_0_var(--brand-border)] transition-transform hover:-translate-y-0.5"
                >
                  Get started free
                </Link>
                <a
                  href="#how"
                  className="inline-flex min-h-[52px] items-center rounded-full border-2 border-[var(--brand-surface)]/60 bg-transparent px-7 text-base font-extrabold text-[var(--brand-canvas)] transition-colors hover:bg-white/10"
                >
                  See how it works ↓
                </a>
              </div>

              <ul className="mt-8 flex flex-wrap gap-2 text-sm font-extrabold text-[var(--brand-surface)]">
                {[
                  "Recurring events & waitlists",
                  "Host check-in links",
                  "Follow-up queue & neighbor list",
                  "Personal share kit",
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
                Free during open beta — no credit card required. Volunteers
                never need an account.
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

        <section id="how" className="scroll-mt-20 pt-20">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm font-extrabold tracking-[0.14em] text-[var(--brand-accent)] uppercase">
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
          className="mt-20 grid scroll-mt-20 overflow-hidden rounded-[2.25rem] border-2 border-[var(--brand-border)] bg-white shadow-[0_8px_0_var(--brand-border)] lg:grid-cols-2"
        >
          <div className="p-8 sm:p-12">
            <p className="text-sm font-extrabold tracking-[0.14em] text-[var(--brand-accent)] uppercase">
              Who it&apos;s for
            </p>
            <h2 className="mt-3 text-4xl leading-tight font-extrabold text-[var(--brand-primary-hover)] sm:text-5xl">
              The races that run after work.
            </h2>
            <p className="mt-5 text-lg leading-relaxed font-semibold text-[var(--brand-muted)]">
              If your field program depends on neighbors, parents, students,
              and first-time volunteers showing up on time, Taro was built for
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
            <TaroLogo
              variant="stacked-reversed"
              height={220}
              className="relative drop-shadow-[0_10px_0_rgba(27,20,38,0.3)]"
              alt="Taro"
            />
            <p className="relative mt-4 max-w-sm font-bold text-[var(--brand-surface)]">
              Tell a neighbor. Fill the shift.
            </p>
          </div>
        </section>

        <section id="beta" className="scroll-mt-20 pt-20">
          <p className="text-sm font-extrabold tracking-[0.14em] text-[var(--brand-accent)] uppercase">
            Free open beta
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
              <h3 className="text-2xl font-extrabold">Taro open beta — Free</h3>
              <ul className="mt-4 space-y-3 font-semibold text-[var(--brand-surface)]">
                <li>No paid tier or credit card during open beta</li>
                <li>Self-serve setup with optional sample data</li>
                <li>Recurring events, waitlists, host check-in, follow-ups, and share kits</li>
              </ul>
              <div className="mt-5 rounded-2xl border border-white/20 bg-white/10 p-4 text-xs leading-relaxed text-[var(--brand-surface)]">
                <p className="font-extrabold tracking-wide text-white uppercase">
                  Open-beta fair-use limits
                </p>
                <ul className="mt-2 space-y-1 font-semibold">
                  <li>• 10 broadcast emails/day &amp; 250/month per new workspace (higher limits on request)</li>
                  <li>• Up to 2,000 rows (2 MiB) per CSV import</li>
                  <li>• Up to 25 new self-serve workspaces per day</li>
                </ul>
              </div>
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
            <h2 className="text-4xl leading-tight font-extrabold sm:text-6xl">
              Your next shift should not depend on a spreadsheet.
            </h2>
            <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed font-semibold text-[var(--brand-surface)]">
              Publish the event. Share the link. Watch the roster fill—and know
              who to expect when it matters.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/get-started"
                className="inline-flex min-h-[52px] items-center rounded-full bg-[var(--brand-canvas)] px-8 text-base font-extrabold text-[var(--brand-primary-hover)] shadow-[0_5px_0_var(--brand-border)] transition-transform hover:-translate-y-0.5"
              >
                Get started free
              </Link>
              <HomeDemoChooser />
            </div>
            <p className="mt-4 text-sm font-bold text-[var(--brand-surface)]">
              Free open beta for grassroots campaigns
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t-2 border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-5 px-6 py-8 text-center sm:flex-row sm:text-left">
          <Link href="/" aria-label="Taro home" className="rounded-full">
            <TaroLogo variant="horizontal" height={34} />
          </Link>
          <p className="text-sm font-bold text-[var(--brand-muted)]">
            Volunteer events and field operations for local campaigns.
          </p>
          <nav
            aria-label="Footer"
            className="flex flex-wrap items-center justify-center gap-4 text-sm font-bold text-[var(--brand-muted)]"
          >
            <Link href="/docs" className="hover:text-[var(--brand-ink)] hover:underline">
              Docs
            </Link>
            <Link href="/privacy" className="hover:text-[var(--brand-ink)] hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-[var(--brand-ink)] hover:underline">
              Terms
            </Link>
            <Link href="/contact" className="hover:text-[var(--brand-ink)] hover:underline">
              Contact
            </Link>
            <Link href="/login" className="hover:text-[var(--brand-ink)] hover:underline">
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
