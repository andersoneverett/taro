import { renderSanitizedMarkdown } from "@/lib/markdown";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";

export interface PublicOrgView {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  brand_color: string;
  timezone: string;
  external_donate_url: string | null;
}

export interface PublicShiftView {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  taken_spots: number;
}

export interface PublicOrgEventCard {
  id: string;
  title: string;
  event_type: string;
  location_type: string;
  address_text: string | null;
  address_public: boolean;
  host_name: string | null;
  shifts: PublicShiftView[];
}

export interface PublicOrgPageData {
  org: PublicOrgView;
  events: PublicOrgEventCard[];
}

export function filterUpcomingPublicShifts<T extends { ends_at: string }>(
  shifts: T[],
  nowMs: number = Date.now(),
): T[] {
  return shifts.filter((shift) => {
    const endsAtMs = Date.parse(shift.ends_at);
    return Number.isFinite(endsAtMs) && endsAtMs > nowMs;
  });
}

export function filterUpcomingPublicEvents<
  T extends { shifts: Array<{ ends_at: string; status: string }> },
>(events: T[], nowMs: number = Date.now()): T[] {
  return events
    .map((event) => ({
      ...event,
      shifts: filterUpcomingPublicShifts(event.shifts, nowMs),
    }))
    .filter((event) =>
      event.shifts.some((shift) => shift.status === "active"),
    );
}

/**
 * Strictly reads ONLY from public_orgs, public_events, and public_shifts using the anon client.
 * Returns null when org is missing, reserved, or suspended.
 */
export async function loadPublicOrgPageData(
  orgSlug: string,
): Promise<PublicOrgPageData | null> {
  const normalizedSlug = orgSlug.trim().toLowerCase();
  if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
    return null;
  }

  const anon = createSupabaseEphemeralAnonClient();
  const { data: orgRow } = await anon
    .from("public_orgs")
    .select(
      "id, name, slug, logo_url, brand_color, timezone, external_donate_url",
    )
    .eq("slug", normalizedSlug)
    .maybeSingle();

  if (!orgRow || !orgRow.id || !orgRow.name || !orgRow.slug) {
    return null;
  }

  const { data: eventRows } = await anon
    .from("public_events")
    .select(
      "id, org_id, title, event_type, location_type, address_text, address_public, host_name, created_at",
    )
    .eq("org_id", orgRow.id)
    .order("created_at", { ascending: false });

  const events = eventRows ?? [];
  const eventIds = events
    .map((e) => e.id)
    .filter((id): id is string => Boolean(id));

  let shiftRows: Array<{
    id: string | null;
    event_id: string | null;
    starts_at: string | null;
    ends_at: string | null;
    capacity: number | null;
    status: string | null;
    taken_spots: number | null;
  }> = [];

  if (eventIds.length > 0) {
    const { data } = await anon
      .from("public_shifts")
      .select("id, event_id, starts_at, ends_at, capacity, status, taken_spots")
      .in("event_id", eventIds)
      .order("starts_at", { ascending: true });
    shiftRows = data ?? [];
  }

  const shiftsByEvent = new Map<string, PublicShiftView[]>();
  for (const s of shiftRows) {
    if (!s.id || !s.event_id || !s.starts_at || !s.ends_at || !s.status) {
      continue;
    }
    const list = shiftsByEvent.get(s.event_id) ?? [];
    list.push({
      id: s.id,
      starts_at: s.starts_at,
      ends_at: s.ends_at,
      capacity: s.capacity,
      status: s.status,
      taken_spots: s.taken_spots ?? 0,
    });
    shiftsByEvent.set(s.event_id, list);
  }

  const nowMs = Date.now();
  const mappedEvents: PublicOrgEventCard[] = events
    .filter((e): e is typeof e & { id: string; title: string } =>
      Boolean(e.id && e.title),
    )
    .map((e) => ({
      id: e.id,
      title: e.title,
      event_type: e.event_type ?? "other",
      location_type: e.location_type ?? "in_person",
      address_text: e.address_public ? e.address_text : null,
      address_public: Boolean(e.address_public),
      host_name: e.host_name,
      shifts: shiftsByEvent.get(e.id) ?? [],
    }));

  return {
    org: {
      id: orgRow.id,
      name: orgRow.name,
      slug: orgRow.slug,
      logo_url: orgRow.logo_url,
      brand_color: orgRow.brand_color ?? "#5B3E8C",
      timezone: orgRow.timezone ?? "UTC",
      external_donate_url: orgRow.external_donate_url,
    },
    events: filterUpcomingPublicEvents(mappedEvents, nowMs),
  };
}

export interface PublicEventPageData {
  org: PublicOrgView;
  event: {
    id: string;
    title: string;
    description_html: string;
    event_type: string;
    location_type: string;
    address_text: string | null; // ALWAYS null when address_public = false
    address_public: boolean;
    visibility: "public" | "unlisted";
    status: "published" | "cancelled";
    host_name: string | null;
  };
  shifts: PublicShiftView[];
}

/**
 * Loads public event details for published (public + unlisted) and cancelled events.
 * Draft events and suspended orgs return null (404).
 * NEVER selects or returns join_url, and masks address_text when address_public = false.
 */
export async function loadPublicEventPageData(
  orgSlug: string,
  eventId: string,
): Promise<PublicEventPageData | null> {
  const normalizedSlug = orgSlug.trim().toLowerCase();
  if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
    return null;
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select(
      "id, name, slug, logo_url, brand_color, timezone, external_donate_url, status",
    )
    .eq("slug", normalizedSlug)
    .eq("status", "active")
    .maybeSingle();

  if (!org) {
    return null;
  }

  const { data: event } = await admin
    .from("events")
    .select(
      "id, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name",
    )
    .eq("id", eventId)
    .eq("org_id", org.id)
    .in("status", ["published", "cancelled"])
    .maybeSingle();

  if (!event) {
    return null;
  }

  const [{ data: shifts }, { data: activeRsvps }] = await Promise.all([
    admin
      .from("shifts")
      .select("id, starts_at, ends_at, capacity, status")
      .eq("event_id", event.id)
      .eq("org_id", org.id)
      .order("starts_at", { ascending: true }),
    admin
      .from("rsvps")
      .select("shift_id")
      .eq("event_id", event.id)
      .eq("org_id", org.id)
      .in("status", ["confirmed", "attended", "no_show"]),
  ]);

  const takenByShift = new Map<string, number>();
  for (const r of activeRsvps ?? []) {
    takenByShift.set(r.shift_id, (takenByShift.get(r.shift_id) ?? 0) + 1);
  }

  const descriptionHtml = await renderSanitizedMarkdown(event.description);

  const mappedShifts: PublicShiftView[] = (shifts ?? []).map((s) => ({
    ...s,
    taken_spots: takenByShift.get(s.id) ?? 0,
  }));

  return {
    org: {
      id: org.id,
      name: org.name,
      slug: org.slug,
      logo_url: org.logo_url,
      brand_color: org.brand_color,
      timezone: org.timezone,
      external_donate_url: org.external_donate_url,
    },
    event: {
      id: event.id,
      title: event.title,
      description_html: descriptionHtml,
      event_type: event.event_type,
      location_type: event.location_type,
      address_text: event.address_public ? event.address_text : null,
      address_public: event.address_public,
      visibility: event.visibility as "public" | "unlisted",
      status: event.status as "published" | "cancelled",
      host_name: event.host_name,
    },
    shifts: filterUpcomingPublicShifts(mappedShifts),
  };
}
