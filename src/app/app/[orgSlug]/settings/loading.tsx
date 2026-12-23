import { SkeletonFormCard, SkeletonHeader } from "@/components/page-skeleton";

export default function OrgSettingsLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader />
      <SkeletonFormCard fields={6} />
    </div>
  );
}
