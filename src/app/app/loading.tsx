import { SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function AppWorkspacesLoading() {
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-6 py-10">
      <SkeletonHeader />
      <SkeletonListRows rows={3} />
    </main>
  );
}
