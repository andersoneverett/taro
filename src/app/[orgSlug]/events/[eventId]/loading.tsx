import { SkeletonFormCard } from "@/components/page-skeleton";

export default function PublicEventLoading() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <div className="bg-[var(--brand-surface)] px-6 py-10">
        <div className="mx-auto max-w-5xl space-y-3">
          <div className="h-3 w-28 animate-pulse rounded bg-white/70" />
          <div className="h-9 w-80 max-w-full animate-pulse rounded-lg bg-white/70" />
        </div>
      </div>
      <main className="mx-auto grid w-full max-w-5xl flex-1 grid-cols-1 gap-8 px-6 py-10 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <SkeletonFormCard fields={2} />
        </div>
        <div className="lg:col-span-5">
          <SkeletonFormCard fields={4} />
        </div>
      </main>
    </div>
  );
}
