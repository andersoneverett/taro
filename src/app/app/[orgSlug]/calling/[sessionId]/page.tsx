import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Calling Session",
};
import { z } from "zod";
import {
  LiveCallClient,
  type SessionSummaryShape,
} from "@/components/live-call-client";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import { resolveCallerDisplayName } from "@/lib/calling/script-utils";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import type { CallMode, CallSessionStatus } from "@/lib/validation/calling";

interface LiveCallPageProps {
  params: Promise<{ orgSlug: string; sessionId: string }>;
}

const uuidSchema = z.string().uuid();

export default async function LiveCallPage({ params }: LiveCallPageProps) {
  const { orgSlug, sessionId } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(
      `/login?next=${encodeURIComponent(`/app/${orgSlug}/calling/${sessionId}`)}`,
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, name, slug, timezone, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some(
    (pa) => pa.org.id === org.id,
  );
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/calling/${sessionId}`));
  }

  if (!uuidSchema.safeParse(sessionId).success) {
    notFound();
  }

  const { data: session } = await admin
    .from("call_sessions")
    .select("id, session_type, title, status, max_attempts, target_event_id")
    .eq("id", sessionId)
    .eq("org_id", org.id)
    .maybeSingle();

  if (!session) {
    notFound();
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const canAccessFinancials = canAccessOrgFinancials(auth, org.id);
  const needsFinancialMfaStepUp = Boolean(
    membership?.role === "organizer" &&
      membership.canCallTime &&
      auth.aal !== "aal2",
  );

  if (session.session_type === "call_time" && !canAccessFinancials) {
    if (needsFinancialMfaStepUp) {
      return (
        <div className="mx-auto max-w-xl rounded-2xl border border-amber-300 bg-amber-50 p-6 shadow-sm">
          <h1 className="text-lg font-bold text-amber-950">
            Two-factor verification required
          </h1>
          <p className="mt-1 text-sm text-amber-900">
            Candidate Call Time sessions require an authenticator app (2FA). Verify your identity to open this session.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href={mfaRedirectPath(
                auth,
                `/app/${org.slug}/calling/${session.id}`,
              )}
              className="inline-flex min-h-[40px] items-center rounded-xl bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
            >
              Verify with authenticator app →
            </Link>
            <Link
              href={`/app/${org.slug}/calling`}
              className="inline-flex min-h-[40px] items-center rounded-xl border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-950"
            >
              Back to Calling
            </Link>
          </div>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-red-200 bg-red-50 p-6 shadow-sm">
        <h1 className="text-lg font-bold text-red-900">Access denied</h1>
        <p className="mt-1 text-sm text-red-800">
          Candidate Call Time sessions are restricted to admins and organizers with Call Time / Donor access.
        </p>
        <Link
          href={`/app/${org.slug}/calling`}
          className="mt-4 inline-flex min-h-[40px] items-center rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-900"
        >
          ← Back to Calling
        </Link>
      </div>
    );
  }

  const { data: summaryData } = await admin.rpc("get_call_session_summary", {
    p_org_id: org.id,
    p_actor_user_id: auth.userId,
    p_actor_aal: auth.aal ?? "aal1",
    p_session_id: session.id,
  });

  const initialSummary = (summaryData ?? {
    session_id: session.id,
    session_type: session.session_type,
    status: session.status,
    queue: {
      pending: 0,
      leased: 0,
      completed: 0,
      skipped: 0,
      dnc_suppressed: 0,
      total: 0,
    },
    total_attempts: 0,
    dispositions: {},
    rsvps_booked: session.session_type === "volunteer_recruitment" ? 0 : null,
    total_pledged_cents: session.session_type === "call_time" ? 0 : null,
  }) as SessionSummaryShape;

  const canWrite =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";

  const { data: authUserData } = await supabase.auth.getUser();
  const callerName = resolveCallerDisplayName({
    userMetadata: (authUserData?.user?.user_metadata ?? null) as Record<
      string,
      unknown
    > | null,
    email: auth.email,
  });

  return (
    <LiveCallClient
      orgSlug={org.slug}
      orgName={org.name}
      callerName={callerName}
      orgTimezone={org.timezone}
      isSuspended={org.status !== "active"}
      isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
      canWrite={canWrite}
      canAccessFinancials={canAccessFinancials}
      session={{
        id: session.id,
        session_type: session.session_type as CallMode,
        title: session.title,
        status: session.status as CallSessionStatus,
        max_attempts: session.max_attempts,
        target_event_id: session.target_event_id,
      }}
      initialSummary={initialSummary}
    />
  );
}
