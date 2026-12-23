import { SkeletonFormCard, SkeletonHeader, SkeletonMetricsGrid } from "@/components/page-skeleton";

export default function WinPlanLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader />
      <SkeletonMetricsGrid count={4} />
      <SkeletonFormCard fields={6} />
    </div>
  );
}
