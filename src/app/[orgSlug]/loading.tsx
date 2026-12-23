import { SkeletonListRows } from "@/components/page-skeleton";

export default function PublicOrgLoading() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <div className="bg-[var(--brand-surface)] px-6 py-12">
        <div className="mx-auto max-w-4xl space-y-3">
          <div className="h-9 w-64 animate-pulse rounded-lg bg-white/70" />
          <div className="h-4 w-48 animate-pulse rounded bg-white/60" />
        </div>
      </div>
      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-10">
        <SkeletonListRows rows={4} />
      </main>
    </div>
  );
}
