import { describe, expect, it } from "vitest";
import { getStatusToken, STATUS_BADGE_TOKENS } from "@/lib/ui/status-badges";

describe("Pass 2: Canonical status badges & US spelling", () => {
  it("uses US spelling Canceled for cancelled DB enum keys", () => {
    expect(STATUS_BADGE_TOKENS.cancelled.label).toBe("Canceled");
    expect(getStatusToken("cancelled").label).toBe("Canceled");
    expect(getStatusToken("CANCELLED").label).toBe("Canceled");
  });

  it("maps core semantic groups consistently", () => {
    expect(getStatusToken("active").dotClass).toContain("emerald");
    expect(getStatusToken("published").dotClass).toContain("emerald");
    expect(getStatusToken("sent").dotClass).toContain("emerald");
    expect(getStatusToken("paused").dotClass).toContain("amber");
    expect(getStatusToken("queued").dotClass).toContain("amber");
    expect(getStatusToken("sending").dotClass).toContain("brand-primary");
    expect(getStatusToken("draft").dotClass).toContain("neutral");
    expect(getStatusToken("failed").dotClass).toContain("red");
  });
});
