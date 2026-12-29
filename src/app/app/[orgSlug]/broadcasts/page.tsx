import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import {
  BroadcastsHub,
  type BroadcastListItem,
} from "@/components/broadcasts-hub";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Broadcasts",
};

interface BroadcastsPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function BroadcastsPage({ params }: BroadcastsPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/broadcasts`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, name, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/broadcasts`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canFinancial = canAccessOrgFinancials(auth, org.id);
  const canCreate =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";

  const [bcRes, segRes, evRes] = await Promise.all([
    admin
      .from("broadcast_emails")
      .select(
        "id, title, subject, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access, status, recipient_snapshot_count, sent_count, failed_count, suppressed_count, unknown_count, bounced_count, complained_count, created_at, updated_at",
      )
      .eq("org_id", org.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }),
    admin
      .from("saved_segments")
      .select("id, name, requires_financial_access, filter_spec")
      .eq("org_id", org.id)
      .order("name", { ascending: true }),
    admin
      .from("events")
      .select("id, title, status")
      .eq("org_id", org.id)
      .eq("status", "published")
      .order("created_at", { ascending: false }),
  ]);

  const allSegments = segRes.data ?? [];
  const segFinMap = new Map<string, boolean>();
  for (const s of allSegments) {
    const spec =
      s.filter_spec && typeof s.filter_spec === "object" && !Array.isArray(s.filter_spec)
        ? (s.filter_spec as Record<string, unknown>)
        : {};
    segFinMap.set(
      s.id,
      s.requires_financial_access || spec.activity_type === "donation_pledge",
    );
  }

  const visibleSegments = canFinancial
    ? allSegments.map((s) => ({ id: s.id, name: s.name }))
    : allSegments
        .filter((s) => !segFinMap.get(s.id))
        .map((s) => ({ id: s.id, name: s.name }));

  const visibleBroadcasts: BroadcastListItem[] = (bcRes.data ?? []).filter((b) => {
    if (canFinancial) return true;
    if (b.requires_financial_access) return false;
    if (b.audience_type === "segment") {
      if (!b.segment_id || !segFinMap.has(b.segment_id)) return false;
      if (segFinMap.get(b.segment_id)) return false;
    }
    return true;
  });

  return (
    <BroadcastsHub
      orgSlug={org.slug}
      canCreate={canCreate}
      isSuspended={org.status !== "active"}
      isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
      initialBroadcasts={visibleBroadcasts}
      segments={visibleSegments}
      events={(evRes.data ?? []).map((e) => ({ id: e.id, title: e.title }))}
    />
  );
}
