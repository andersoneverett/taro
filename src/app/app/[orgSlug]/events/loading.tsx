import { SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function OrgEventsLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader hasAction />
      <SkeletonListRows rows={5} />
    </div>
  );
}
