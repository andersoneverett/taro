import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { BroadcastDetailComposer } from "@/components/broadcast-detail-composer";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import {
  computePostgresJsonbSha256,
  isBroadcastFinancialLive,
} from "@/lib/email/broadcast";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Broadcast Email",
};

interface BroadcastDetailPageProps {
  params: Promise<{ orgSlug: string; broadcastId: string }>;
}

const uuidSchema = z.string().uuid();

export default async function BroadcastDetailPage({
  params,
}: BroadcastDetailPageProps) {
  const { orgSlug, broadcastId } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(
      `/login?next=${encodeURIComponent(`/app/${orgSlug}/broadcasts/${broadcastId}`)}`,
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, name, status, org_private_settings(paid_for_by, mailing_address)")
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
    redirect(
      mfaRedirectPath(auth, `/app/${org.slug}/broadcasts/${broadcastId}`),
    );
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    notFound();
  }

  const { data: broadcast } = await admin
    .from("broadcast_emails")
    .select(
      "id, org_id, title, subject, preview_text, body_markdown, cta_label, cta_url, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access, status, recipient_snapshot_count, sent_count, failed_count, suppressed_count, unknown_count, bounced_count, complained_count, queued_at, completed_at, cancelled_at, created_at, updated_at",
    )
    .eq("id", broadcastId)
    .eq("org_id", org.id)
    .maybeSingle();

  if (!broadcast) {
    notFound();
  }

  const canFinancial = canAccessOrgFinancials(auth, org.id);
  const isFinancial = await isBroadcastFinancialLive(admin, broadcast);
  if (isFinancial && !canFinancial) {
    redirect(`/app/${org.slug}/broadcasts`);
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canEdit =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";
  const canSend = effectiveRole === "admin" && auth.aal === "aal2" && org.status === "active";

  const [segRes, evRes] = await Promise.all([
    admin
      .from("saved_segments")
      .select("id, name, requires_financial_access, filter_spec")
      .eq("org_id", org.id)
      .order("name", { ascending: true }),
    admin
      .from("events")
      .select("id, title")
      .eq("org_id", org.id)
      .eq("status", "published")
      .order("created_at", { ascending: false }),
  ]);

  const allSegments = segRes.data ?? [];
  let initialSegmentHash: string | null = null;
  const visibleSegments: Array<{ id: string; name: string }> = [];
  for (const s of allSegments) {
    const spec =
      s.filter_spec && typeof s.filter_spec === "object" && !Array.isArray(s.filter_spec)
        ? (s.filter_spec as Record<string, unknown>)
        : {};
    const segFinancial =
      s.requires_financial_access || spec.activity_type === "donation_pledge";
    if (canFinancial || !segFinancial) {
      visibleSegments.push({ id: s.id, name: s.name });
    }
    if (broadcast.audience_type === "segment" && broadcast.segment_id === s.id) {
      initialSegmentHash = computePostgresJsonbSha256(s.filter_spec);
    }
  }

  const settings = Array.isArray(org.org_private_settings)
    ? org.org_private_settings[0]
    : org.org_private_settings;

  return (
    <div className="space-y-4">
      <Link
        href={`/app/${org.slug}/broadcasts`}
        className="inline-flex items-center text-sm font-semibold text-[var(--brand-primary)] hover:underline"
      >
        ← Back to Broadcasts
      </Link>

      <BroadcastDetailComposer
        orgSlug={org.slug}
        actorEmail={auth.email}
        canEdit={canEdit}
        canSend={canSend}
        isSuspended={org.status !== "active"}
        isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
        hasDisclosures={Boolean(
          settings?.paid_for_by?.trim() || settings?.mailing_address?.trim(),
        )}
        initialBroadcast={broadcast}
        initialSegmentHash={initialSegmentHash}
        segments={visibleSegments}
        events={evRes.data ?? []}
      />
    </div>
  );
}
