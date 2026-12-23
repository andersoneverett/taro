import { SkeletonFormCard, SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function SupporterProfileLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader hasAction />
      <SkeletonFormCard fields={6} />
      <SkeletonListRows rows={4} />
    </div>
  );
}
