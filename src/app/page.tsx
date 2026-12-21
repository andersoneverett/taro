export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-surface)] p-8 shadow-sm">
        <p className="text-sm font-semibold tracking-wide text-[var(--brand-accent)] uppercase">
          Stage 1 Foundation
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-[var(--brand-ink)] sm:text-4xl">
          AllPolitics
        </h1>
        <p className="mt-3 text-base leading-relaxed text-[var(--brand-muted)]">
          Multi-tenant volunteer event and shift operations for local and
          down-ballot campaigns.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-sm font-medium">
          <span className="inline-flex items-center rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-white">
            Schema &amp; RLS Ready
          </span>
          <span className="inline-flex items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 py-2 text-[var(--brand-primary)]">
            V0.1 Spec
          </span>
        </div>
      </section>
    </main>
  );
}
