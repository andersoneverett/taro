export function SkeletonHeader({ hasAction = false }: { hasAction?: boolean }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
    >
      <div className="space-y-2.5">
        <div className="h-3 w-24 animate-pulse rounded bg-[var(--brand-surface)]" />
        <div className="h-7 w-56 animate-pulse rounded-lg bg-[var(--brand-surface)]" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded bg-[var(--brand-canvas)]" />
      </div>
      {hasAction ? (
        <div className="h-10 w-36 animate-pulse rounded-xl bg-[var(--brand-surface)]" />
      ) : null}
    </div>
  );
}

export function SkeletonMetricsGrid({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm"
        >
          <div className="h-3 w-20 animate-pulse rounded bg-[var(--brand-canvas)]" />
          <div className="mt-3 h-7 w-16 animate-pulse rounded-lg bg-[var(--brand-surface)]" />
          <div className="mt-2 h-3 w-28 animate-pulse rounded bg-[var(--brand-canvas)]" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonListRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-[var(--brand-border)] overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-sm">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
        >
          <div className="space-y-2">
            <div className="h-4 w-48 animate-pulse rounded bg-[var(--brand-surface)]" />
            <div className="h-3 w-64 max-w-full animate-pulse rounded bg-[var(--brand-canvas)]" />
          </div>
          <div className="h-8 w-24 animate-pulse rounded-lg bg-[var(--brand-canvas)]" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonFormCard({ fields = 4 }: { fields?: number }) {
  return (
    <div className="space-y-5 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
      <div className="h-5 w-40 animate-pulse rounded bg-[var(--brand-surface)]" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {Array.from({ length: fields }).map((_, idx) => (
          <div key={idx} className="space-y-2">
            <div className="h-3 w-24 animate-pulse rounded bg-[var(--brand-canvas)]" />
            <div className="h-10 w-full animate-pulse rounded-xl bg-[var(--brand-canvas)]" />
          </div>
        ))}
      </div>
      <div className="h-11 w-36 animate-pulse rounded-xl bg-[var(--brand-surface)]" />
    </div>
  );
}
