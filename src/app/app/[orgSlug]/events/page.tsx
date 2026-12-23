import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Events",
};
import { EventsManager } from "@/components/events-manager";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgEventsPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgEventsPage({ params }: OrgEventsPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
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
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/events`));
  }
  const isReadOnlyPlatformAdmin = !membership && auth.isPlatformAdmin;

  const { data: rows, error: eventsError } = await admin
    .from("events")
    .select(
      "id, title, event_type, location_type, address_text, address_public, visibility, status, host_name, event_private_details(join_url), shifts(id, starts_at, ends_at, capacity, status, sequence)",
    )
    .eq("org_id", org.id)
    .order("created_at", { ascending: false });

  if (eventsError) {
    logger.error("Failed to load org events", {
      route: "/app/[orgSlug]/events",
      org_id: org.id,
      pg_code: eventsError.code ?? "unknown",
      message: eventsError.message,
    });
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
            Events &amp; Shifts
          </h1>
        </div>
        <QueryErrorState title="Couldn't load events" />
      </div>
    );
  }

  const initialEvents = (rows ?? []).map((event) => {
    const priv = Array.isArray(event.event_private_details)
      ? event.event_private_details[0]
      : event.event_private_details;
    const sortedShifts = [...(event.shifts ?? [])].sort(
      (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at),
    );
    return {
      id: event.id,
      title: event.title,
      event_type: event.event_type,
      location_type: event.location_type as "in_person" | "virtual" | "hybrid",
      address_text: event.address_text,
      address_public: event.address_public,
      join_url: priv?.join_url ?? null,
      visibility: event.visibility as "public" | "unlisted",
      status: event.status as "draft" | "published" | "cancelled",
      host_name: event.host_name,
      shifts: sortedShifts,
    };
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
          Events &amp; Shifts
        </h1>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          Create, publish, duplicate for next week, edit shift times, or cancel
          events for <strong>{org.name}</strong>.
        </p>
      </div>
      <EventsManager
        orgSlug={org.slug}
        orgTimezone={org.timezone}
        isSuspended={org.status !== "active"}
        isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
        initialEvents={initialEvents}
      />
    </div>
  );
}
