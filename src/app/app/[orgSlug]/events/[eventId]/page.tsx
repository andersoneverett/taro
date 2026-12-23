import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Event Details",
};
import { EventDetailEditor } from "@/components/event-detail-editor";
import { QueryErrorState } from "@/components/query-error-state";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { renderSanitizedMarkdown } from "@/lib/markdown";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface EventDetailPageProps {
  params: Promise<{ orgSlug: string; eventId: string }>;
  searchParams?: Promise<{ tab?: string }>;
}

export default async function EventDetailPage({
  params,
  searchParams,
}: EventDetailPageProps) {
  const { orgSlug, eventId } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const initialTab: "checkin" | "edit" =
    resolvedSearchParams?.tab === "edit" ? "edit" : "checkin";
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect("/login");
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, timezone, status")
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
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/events/${eventId}`));
  }
  const isReadOnlyPlatformAdmin = !membership && auth.isPlatformAdmin;

  const [
    { data: event, error: eventError },
    { data: rsvpRows, error: rsvpsError },
  ] = await Promise.all([
    admin
      .from("events")
      .select(
        "id, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, event_private_details(join_url), shifts(id, starts_at, ends_at, capacity, status, sequence)",
      )
      .eq("id", eventId)
      .eq("org_id", org.id)
      .maybeSingle(),
    admin
      .from("rsvps")
      .select(
        "id, shift_id, person_id, status, created_at, updated_at, people!rsvps_person_id_org_id_fkey!inner(id, first_name, last_name, email, phone, reminders_opt_out)",
      )
      .eq("event_id", eventId)
      .eq("org_id", org.id)
      .order("created_at", { ascending: true }),
  ]);

  if (eventError || rsvpsError) {
    const err = eventError ?? rsvpsError;
    logger.error("Failed to load event detail", {
      route: "/app/[orgSlug]/events/[eventId]",
      org_id: org.id,
      pg_code: err?.code ?? "unknown",
      message: err?.message ?? "unknown",
    });
    return <QueryErrorState title="Couldn't load event details" />;
  }

  if (!event) {
    notFound();
  }

  const initialRsvps = (rsvpRows ?? []).map((row) => {
    const person = Array.isArray(row.people) ? row.people[0]! : row.people;
    return {
      id: row.id,
      shift_id: row.shift_id,
      person_id: row.person_id,
      status: row.status as "confirmed" | "cancelled" | "attended" | "no_show",
      created_at: row.created_at,
      updated_at: row.updated_at,
      person: {
        id: person.id,
        first_name: person.first_name,
        last_name: person.last_name,
        email: person.email,
        phone: person.phone,
        reminders_opt_out: person.reminders_opt_out,
      },
    };
  });

  const priv = Array.isArray(event.event_private_details)
    ? event.event_private_details[0]
    : event.event_private_details;
  const descriptionHtml = await renderSanitizedMarkdown(event.description);
  const sortedShifts = [...(event.shifts ?? [])]
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
    .map((s) => ({
      ...s,
      status: s.status as "active" | "cancelled",
    }));

  return (
    <EventDetailEditor
      orgSlug={org.slug}
      orgTimezone={org.timezone}
      isSuspended={org.status !== "active"}
      isReadOnlyPlatformAdmin={isReadOnlyPlatformAdmin}
      initialTab={initialTab}
      initialRsvps={initialRsvps}
      initialEvent={{
        id: event.id,
        title: event.title,
        description: event.description,
        description_html: descriptionHtml,
        event_type: event.event_type,
        location_type: event.location_type as "in_person" | "virtual" | "hybrid",
        address_text: event.address_text,
        address_public: event.address_public,
        join_url: priv?.join_url ?? null,
        visibility: event.visibility as "public" | "unlisted",
        status: event.status as "draft" | "published" | "cancelled",
        host_name: event.host_name,
        shifts: sortedShifts,
      }}
    />
  );
}
