import { notFound, redirect } from "next/navigation";
import { EventDetailEditor } from "@/components/event-detail-editor";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import { renderSanitizedMarkdown } from "@/lib/markdown";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface EventDetailPageProps {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export default async function EventDetailPage({ params }: EventDetailPageProps) {
  const { orgSlug, eventId } = await params;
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
  if (!membership) {
    redirect("/app");
  }
  if (membership.role === "admin" && auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/events/${eventId}`));
  }

  const { data: event } = await admin
    .from("events")
    .select(
      "id, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, event_private_details(join_url), shifts(id, starts_at, ends_at, capacity, status, sequence)",
    )
    .eq("id", eventId)
    .eq("org_id", org.id)
    .maybeSingle();

  if (!event) {
    notFound();
  }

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
