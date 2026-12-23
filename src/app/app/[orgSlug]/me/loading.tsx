import { SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function SupporterPortalLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader />
      <SkeletonListRows rows={4} />
    </div>
  );
}
