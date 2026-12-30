import { cache } from "react";
import { logger } from "@/lib/logger";
import { renderSanitizedMarkdown } from "@/lib/markdown";
import {
  createSupabaseAdminClient,
  createSupabaseEphemeralAnonClient,
} from "@/lib/supabase/server";
import type {
  PublicOrgEventCard,
  PublicShiftView,
} from "@/lib/events/series-grouping";
import { RESERVED_ORG_SLUGS } from "@/lib/validation/org";

export {
  groupEventsBySeries,
  type GroupedPublicEventCard,
  type PublicOrgEventCard,
  type PublicShiftView,
} from "@/lib/events/series-grouping";

export interface PublicOrgView {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  brand_color: string;
  timezone: string;
  external_donate_url: string | null;
  is_demo?: boolean;
}

export interface PublicOrgPageData {
  org: PublicOrgView;
  events: PublicOrgEventCard[];
  queryError?: string | null;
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
 * Wrapped in React cache() so generateMetadata and the page component share one fetch per request.
 * Returns null when org is missing, reserved, or suspended.
 */
export const loadPublicOrgPageData = cache(
  async (orgSlug: string): Promise<PublicOrgPageData | null> => {
    const normalizedSlug = orgSlug.trim().toLowerCase();
    if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
      return null;
    }

    const anon = createSupabaseEphemeralAnonClient();
    const { data: orgRow, error: orgError } = await anon
      .from("public_orgs")
      .select(
        "id, name, slug, logo_url, brand_color, timezone, external_donate_url",
      )
      .eq("slug", normalizedSlug)
      .maybeSingle();

    if (orgError) {
      logger.error("Failed to load public organization", {
        route: "/[orgSlug]",
        pg_code: orgError.code ?? "unknown",
        message: orgError.message,
      });
      throw new Error("Unable to load organization right now.");
    }

    if (!orgRow || !orgRow.id || !orgRow.name || !orgRow.slug) {
      return null;
    }

    const org: PublicOrgView = {
      id: orgRow.id,
      name: orgRow.name,
      slug: orgRow.slug,
      logo_url: orgRow.logo_url,
      brand_color: orgRow.brand_color ?? "#5B3E8C",
      timezone: orgRow.timezone ?? "UTC",
      external_donate_url: orgRow.external_donate_url,
      is_demo: orgRow.slug === "maple-valley-neighbors",
    };

    const { data: eventRows, error: eventsError } = await anon
      .from("public_events")
      .select(
        "id, org_id, title, event_type, location_type, address_text, address_public, host_name, hero_image_url, event_tags, series_id, occurrence_index, created_at",
      )
      .eq("org_id", orgRow.id)
      .order("created_at", { ascending: false });

    if (eventsError) {
      logger.error("Failed to load public events", {
        route: "/[orgSlug]",
        pg_code: eventsError.code ?? "unknown",
        message: eventsError.message,
      });
      return {
        org,
        events: [],
        queryError: "Couldn't load upcoming events right now.",
      };
    }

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
      waitlist_enabled: boolean | null;
      has_waitlist: boolean | null;
    }> = [];

    if (eventIds.length > 0) {
      const { data, error: shiftsError } = await anon
        .from("public_shifts")
        .select(
          "id, event_id, starts_at, ends_at, capacity, status, taken_spots, waitlist_enabled, has_waitlist",
        )
        .in("event_id", eventIds)
        .order("starts_at", { ascending: true });
      if (shiftsError) {
        logger.error("Failed to load public shifts", {
          route: "/[orgSlug]",
          pg_code: shiftsError.code ?? "unknown",
          message: shiftsError.message,
        });
        return {
          org,
          events: [],
          queryError: "Couldn't load event shifts right now.",
        };
      }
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
        waitlist_enabled: Boolean(s.waitlist_enabled),
        has_waitlist: Boolean(s.has_waitlist),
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
        hero_image_url: e.hero_image_url ?? null,
        event_tags: Array.isArray(e.event_tags) ? e.event_tags : [],
        series_id: e.series_id ?? null,
        occurrence_index: e.occurrence_index ?? null,
        shifts: shiftsByEvent.get(e.id) ?? [],
      }));

    return {
      org,
      events: filterUpcomingPublicEvents(mappedEvents, nowMs),
      queryError: null,
    };
  },
);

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
    hero_image_url: string | null;
    accessibility_flags: string[];
    accessibility_note: string | null;
    event_tags: string[];
  };
  shifts: PublicShiftView[];
  queryError?: string | null;
}

/**
 * Loads public event details for published (public + unlisted) and cancelled events.
 * Wrapped in React cache() so generateMetadata and the page component share one fetch per request.
 * Draft events and suspended orgs return null (404).
 * NEVER selects or returns join_url, and masks address_text when address_public = false.
 */
export const loadPublicEventPageData = cache(
  async (
    orgSlug: string,
    eventId: string,
  ): Promise<PublicEventPageData | null> => {
    const normalizedSlug = orgSlug.trim().toLowerCase();
    if (!normalizedSlug || RESERVED_ORG_SLUGS.has(normalizedSlug)) {
      return null;
    }

    const admin = createSupabaseAdminClient();
    const { data: org, error: orgError } = await admin
      .from("orgs")
      .select(
        "id, name, slug, logo_url, brand_color, timezone, external_donate_url, status, is_demo",
      )
      .eq("slug", normalizedSlug)
      .eq("status", "active")
      .maybeSingle();

    if (orgError) {
      logger.error("Failed to load public event org", {
        route: "/[orgSlug]/events/[eventId]",
        pg_code: orgError.code ?? "unknown",
        message: orgError.message,
      });
      throw new Error("Unable to load event right now.");
    }

    if (!org) {
      return null;
    }

    const { data: event, error: eventError } = await admin
      .from("events")
      .select(
        "id, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, hero_image_url, accessibility_flags, accessibility_note, event_tags",
      )
      .eq("id", eventId)
      .eq("org_id", org.id)
      .in("status", ["published", "cancelled"])
      .maybeSingle();

    if (eventError) {
      logger.error("Failed to load public event", {
        route: "/[orgSlug]/events/[eventId]",
        pg_code: eventError.code ?? "unknown",
        message: eventError.message,
      });
      throw new Error("Unable to load event right now.");
    }

    if (!event) {
      return null;
    }

    const [
      { data: shifts, error: shiftsError },
      { data: activeRsvps, error: rsvpsError },
      { data: waitingRows },
    ] = await Promise.all([
      admin
        .from("shifts")
        .select("id, starts_at, ends_at, capacity, status, waitlist_enabled")
        .eq("event_id", event.id)
        .eq("org_id", org.id)
        .order("starts_at", { ascending: true }),
      admin
        .from("rsvps")
        .select("shift_id")
        .eq("event_id", event.id)
        .eq("org_id", org.id)
        .in("status", ["confirmed", "attended", "no_show"]),
      admin
        .from("shift_waitlist_entries")
        .select("shift_id")
        .eq("event_id", event.id)
        .eq("org_id", org.id)
        .eq("status", "waiting"),
    ]);

    const descriptionHtml = await renderSanitizedMarkdown(event.description);

    if (shiftsError || rsvpsError) {
      logger.error("Failed to load public event shifts", {
        route: "/[orgSlug]/events/[eventId]",
        pg_code: shiftsError?.code ?? rsvpsError?.code ?? "unknown",
        message: shiftsError?.message ?? rsvpsError?.message ?? "unknown",
      });
      return {
        org: {
          id: org.id,
          name: org.name,
          slug: org.slug,
          logo_url: org.logo_url,
          brand_color: org.brand_color,
          timezone: org.timezone,
          external_donate_url: org.external_donate_url,
          is_demo: org.is_demo,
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
          hero_image_url: event.hero_image_url ?? null,
          accessibility_flags: Array.isArray(event.accessibility_flags)
            ? event.accessibility_flags
            : [],
          accessibility_note: event.accessibility_note ?? null,
          event_tags: Array.isArray(event.event_tags) ? event.event_tags : [],
        },
        shifts: [],
        queryError: "Couldn't load available shifts right now.",
      };
    }

    const takenByShift = new Map<string, number>();
    for (const r of activeRsvps ?? []) {
      takenByShift.set(r.shift_id, (takenByShift.get(r.shift_id) ?? 0) + 1);
    }
    const hasWaitlistSet = new Set<string>(
      (waitingRows ?? []).map((w) => w.shift_id),
    );

    const mappedShifts: PublicShiftView[] = (shifts ?? []).map((s) => ({
      ...s,
      taken_spots: takenByShift.get(s.id) ?? 0,
      waitlist_enabled: Boolean(s.waitlist_enabled),
      has_waitlist: hasWaitlistSet.has(s.id),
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
        is_demo: org.is_demo,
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
        hero_image_url: event.hero_image_url ?? null,
        accessibility_flags: Array.isArray(event.accessibility_flags)
          ? event.accessibility_flags
          : [],
        accessibility_note: event.accessibility_note ?? null,
        event_tags: Array.isArray(event.event_tags) ? event.event_tags : [],
      },
      shifts: filterUpcomingPublicShifts(mappedShifts),
      queryError: null,
    };
  },
);
