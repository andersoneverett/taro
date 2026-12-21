import { describe, expect, it } from "vitest";
import {
  createEventSchema,
  patchEventSchema,
  shiftInputSchema,
  validateEventLocationState,
} from "@/lib/validation/event";

describe("Stage 3 event & shift validation", () => {
  const futureStart = "2027-01-10T15:00:00.000Z";
  const futureEnd = "2027-01-10T17:00:00.000Z";

  it("enforces location matrix (in_person, virtual, hybrid)", () => {
    expect(
      validateEventLocationState({
        location_type: "in_person",
        address_text: "100 Main St",
        join_url: null,
      }),
    ).toEqual([]);
    expect(
      validateEventLocationState({
        location_type: "in_person",
        address_text: null,
        join_url: null,
      }).map((i) => i.field),
    ).toEqual(["address_text"]);

    expect(
      validateEventLocationState({
        location_type: "virtual",
        address_text: null,
        join_url: "https://meet.example.org/room",
      }),
    ).toEqual([]);
    expect(
      validateEventLocationState({
        location_type: "virtual",
        address_text: null,
        join_url: null,
      }).map((i) => i.field),
    ).toEqual(["join_url"]);

    expect(
      validateEventLocationState({
        location_type: "hybrid",
        address_text: "100 Main St",
        join_url: null,
      }).map((i) => i.field),
    ).toEqual(["join_url"]);
    expect(
      validateEventLocationState({
        location_type: "hybrid",
        address_text: null,
        join_url: null,
      }).map((i) => i.field),
    ).toEqual(["address_text", "join_url"]);
  });

  it("rejects javascript:/http: join_url and requires >=1 shift for published events", () => {
    expect(
      createEventSchema.safeParse({
        title: "Virtual Call",
        event_type: "phonebank",
        location_type: "virtual",
        join_url: "javascript:alert(1)",
        status: "draft",
      }).success,
    ).toBe(false);

    expect(
      createEventSchema.safeParse({
        title: "No Shifts Published",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        status: "published",
        shifts: [],
      }).success,
    ).toBe(false);

    const valid = createEventSchema.safeParse({
      title: "Valid Canvass",
      event_type: "canvass",
      location_type: "in_person",
      address_text: "100 Main St",
      address_public: false,
      status: "published",
      shifts: [{ starts_at: futureStart, ends_at: futureEnd, capacity: 12 }],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.address_public).toBe(false);
    }
  });

  it("blocks setting status=cancelled through PATCH schema", () => {
    expect(patchEventSchema.safeParse({ status: "cancelled" }).success).toBe(false);
    expect(patchEventSchema.safeParse({}).success).toBe(false);
    expect(patchEventSchema.safeParse({ address_public: false }).success).toBe(true);
  });

  it("validates shift ends_at > starts_at and capacity > 0", () => {
    expect(
      shiftInputSchema.safeParse({ starts_at: futureEnd, ends_at: futureStart }).success,
    ).toBe(false);
    expect(
      shiftInputSchema.safeParse({ starts_at: futureStart, ends_at: futureEnd, capacity: 0 })
        .success,
    ).toBe(false);
    expect(
      shiftInputSchema.safeParse({ starts_at: futureStart, ends_at: futureEnd, capacity: null })
        .success,
    ).toBe(true);
  });
});
