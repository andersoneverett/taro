export interface PublicShiftView {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  taken_spots: number;
  waitlist_enabled: boolean;
  has_waitlist: boolean;
}

export interface PublicOrgEventCard {
  id: string;
  title: string;
  event_type: string;
  location_type: string;
  address_text: string | null;
  address_public: boolean;
  host_name: string | null;
  hero_image_url?: string | null;
  event_tags?: string[];
  series_id: string | null;
  occurrence_index: number | null;
  shifts: PublicShiftView[];
}

export interface GroupedPublicEventCard {
  primary: PublicOrgEventCard;
  moreOccurrences: PublicOrgEventCard[];
}

/**
 * Groups recurring series occurrences into a single card showing the next
 * upcoming date plus remaining dates sorted chronologically.
 */
export function groupEventsBySeries(
  events: ReadonlyArray<PublicOrgEventCard>,
): GroupedPublicEventCard[] {
  const bySeries = new Map<string, PublicOrgEventCard[]>();
  const standalone: PublicOrgEventCard[] = [];

  for (const ev of events) {
    if (ev.series_id) {
      const list = bySeries.get(ev.series_id) ?? [];
      list.push(ev);
      bySeries.set(ev.series_id, list);
    } else {
      standalone.push(ev);
    }
  }

  const getNextStartMs = (ev: PublicOrgEventCard): number => {
    const firstActive = ev.shifts.find((s) => s.status === "active");
    if (!firstActive) return Number.POSITIVE_INFINITY;
    const ms = Date.parse(firstActive.starts_at);
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  };

  const groups: GroupedPublicEventCard[] = [];
  for (const ev of standalone) {
    groups.push({ primary: ev, moreOccurrences: [] });
  }
  for (const list of bySeries.values()) {
    const sorted = [...list].sort((a, b) => getNextStartMs(a) - getNextStartMs(b));
    groups.push({
      primary: sorted[0]!,
      moreOccurrences: sorted.slice(1),
    });
  }

  return groups.sort(
    (a, b) => getNextStartMs(a.primary) - getNextStartMs(b.primary),
  );
}
