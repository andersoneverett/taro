import { SkeletonFormCard, SkeletonHeader } from "@/components/page-skeleton";

export default function LiveCallSessionLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader />
      <SkeletonFormCard fields={4} />
    </div>
  );
}
