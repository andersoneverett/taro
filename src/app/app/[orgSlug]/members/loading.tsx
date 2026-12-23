import { SkeletonFormCard, SkeletonHeader, SkeletonListRows } from "@/components/page-skeleton";

export default function OrgMembersLoading() {
  return (
    <div className="space-y-6">
      <SkeletonHeader />
      <SkeletonFormCard fields={2} />
      <SkeletonListRows rows={4} />
    </div>
  );
}
