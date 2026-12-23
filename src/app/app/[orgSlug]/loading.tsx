import { SkeletonHeader, SkeletonListRows, SkeletonMetricsGrid } from "@/components/page-skeleton";

export default function OrgOverviewLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader hasAction />
      <SkeletonMetricsGrid count={4} />
      <SkeletonListRows rows={4} />
    </div>
  );
}
