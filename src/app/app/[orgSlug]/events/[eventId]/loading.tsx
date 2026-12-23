import { SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function OrgEventDetailLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader hasAction />
      <SkeletonListRows rows={5} />
    </div>
  );
}
