import { SkeletonHeader, SkeletonListRows, SkeletonMetricsGrid } from "@/components/page-skeleton";

export default function OrgPeopleLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader hasAction />
      <SkeletonMetricsGrid count={4} />
      <SkeletonListRows rows={6} />
    </div>
  );
}
