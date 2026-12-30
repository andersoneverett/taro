import { describe, expect, it } from "vitest";
import { groupEventsBySeries, type PublicOrgEventCard } from "@/lib/public-pages";
import {
  encodeQrMatrix,
  renderQrSvgPath,
  renderQrSvgString,
} from "@/lib/qr";

function makeCard(
  overrides: Partial<PublicOrgEventCard> & { startsAt?: string },
): PublicOrgEventCard {
  const startsAt = overrides.startsAt ?? "2027-02-01T18:00:00Z";
  return {
    id: overrides.id ?? "ev-1",
    title: overrides.title ?? "Weekly Phonebank",
    event_type: overrides.event_type ?? "phonebank",
    location_type: overrides.location_type ?? "virtual",
    address_text: overrides.address_text ?? null,
    address_public: overrides.address_public ?? false,
    host_name: overrides.host_name ?? null,
    series_id: overrides.series_id ?? null,
    occurrence_index: overrides.occurrence_index ?? null,
    shifts: overrides.shifts ?? [
      {
        id: `shift-${overrides.id ?? "ev-1"}`,
        starts_at: startsAt,
        ends_at: "2027-02-01T20:00:00Z",
        capacity: 20,
        status: "active",
        taken_spots: 2,
        waitlist_enabled: true,
        has_waitlist: false,
      },
    ],
  };
}

describe("Offline SVG QR encoder (src/lib/qr.ts)", () => {
  it("produces a square boolean matrix with valid finder patterns for a URL", () => {
    const matrix = encodeQrMatrix("https://taro.example/my-org/events/12345");
    const size = matrix.length;
    expect(size).toBeGreaterThanOrEqual(21);
    for (const row of matrix) {
      expect(row.length).toBe(size);
    }

    // Top-left 7x7 finder outer border should be dark modules.
    for (let i = 0; i < 7; i += 1) {
      expect(matrix[0]![i]).toBe(true);
      expect(matrix[6]![i]).toBe(true);
      expect(matrix[i]![0]).toBe(true);
      expect(matrix[i]![6]).toBe(true);
    }
    // Inner 3x3 dark square.
    for (let r = 2; r <= 4; r += 1) {
      for (let c = 2; c <= 4; c += 1) {
        expect(matrix[r]![c]).toBe(true);
      }
    }
    // Separator immediately outside finder is light.
    expect(matrix[7]![0]).toBe(false);
    expect(matrix[0]![7]).toBe(false);
  });

  it("renders pure inline SVG with quiet zone and zero external resource references", () => {
    const { viewBoxSize, pathD } = renderQrSvgPath(
      encodeQrMatrix("https://taro.example/org/join?ref=abc12345"),
    );
    expect(viewBoxSize).toBeGreaterThanOrEqual(29);
    expect(pathD.startsWith("M")).toBe(true);

    const svg = renderQrSvgString("https://taro.example/org/join?ref=abc12345", 160);
    expect(svg).toContain("<svg");
    expect(svg).toContain('width="160"');
    expect(svg).toContain('height="160"');
    expect(svg).toContain("viewBox=");
    expect(svg).not.toContain("<image");
    expect(svg).not.toContain("href=");
    expect(svg).not.toContain("src=");
  });

  it("encodes empty strings as Version 1 and rejects oversized payloads", () => {
    const empty = encodeQrMatrix("");
    expect(empty.length).toBe(21);
    expect(() => encodeQrMatrix("a".repeat(300))).toThrow();
  });
});

describe("groupEventsBySeries (src/lib/public-pages.ts)", () => {
  it("groups events sharing a series_id and keeps standalone events ungrouped", () => {
    const events: PublicOrgEventCard[] = [
      makeCard({
        id: "ev-a2",
        series_id: "series-1",
        occurrence_index: 2,
        startsAt: "2027-02-08T18:00:00Z",
      }),
      makeCard({
        id: "ev-solo",
        title: "Town Hall",
        series_id: null,
        startsAt: "2027-02-03T18:00:00Z",
      }),
      makeCard({
        id: "ev-a1",
        series_id: "series-1",
        occurrence_index: 1,
        startsAt: "2027-02-01T18:00:00Z",
      }),
    ];

    const grouped = groupEventsBySeries(events);
    expect(grouped).toHaveLength(2);

    expect(grouped[0]!.primary.id).toBe("ev-a1");
    expect(grouped[0]!.moreOccurrences.map((e) => e.id)).toEqual(["ev-a2"]);

    expect(grouped[1]!.primary.id).toBe("ev-solo");
    expect(grouped[1]!.moreOccurrences).toHaveLength(0);
  });
});
