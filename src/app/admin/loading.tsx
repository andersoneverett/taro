import { SkeletonFormCard, SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function AdminConsoleLoading() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
      <SkeletonHeader />
      <SkeletonFormCard fields={4} />
      <SkeletonListRows rows={4} />
    </main>
  );
}
