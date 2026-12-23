import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatPhoneDisplay,
  formatShortDate,
  nextSensibleDaytimeShift,
} from "@/lib/ui/format";

const ROOT = path.resolve(__dirname, "../..");

function readFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 7 — List-first screens, search/pagination, and accessibility polish", () => {
  it("formats US phone numbers, short dates, and sensible daytime default shift slots", () => {
    expect(formatPhoneDisplay("+15551234567")).toBe("(555) 123-4567");
    expect(formatPhoneDisplay("555-987-6543")).toBe("(555) 987-6543");
    expect(formatPhoneDisplay("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(formatPhoneDisplay(null)).toBe("");

    expect(formatShortDate("2026-12-23")).toBe("Dec 23, 2026");
    expect(formatShortDate(null)).toBe("—");

    const ref = new Date(2026, 11, 23, 18, 30, 0); // Dec 23, 2026 6:30 PM local
    const slot = nextSensibleDaytimeShift(ref);
    expect(slot.starts_at).toBe("2026-12-24T10:00");
    expect(slot.ends_at).toBe("2026-12-24T12:00");
  });

  it("provides Stage 7 helper components", () => {
    for (const rel of [
      "src/components/copy-public-url-button.tsx",
      "src/components/field-log-tabs.tsx",
      "src/components/public-org-events-list.tsx",
    ]) {
      expect(existsSync(path.join(ROOT, rel)), `Missing ${rel}`).toBe(true);
    }
  });

  it("makes Events, Field Log + Debriefs, Calling Hub, and Admin Console list-first with search/pagination", () => {
    const eventsMgr = readFile("src/components/events-manager.tsx");
    expect(eventsMgr).toContain("+ New Event");
    expect(eventsMgr).toContain("nextSensibleDaytimeShift");
    expect(eventsMgr).toContain("Show more events");

    const fieldLogPage = readFile("src/app/app/[orgSlug]/field-log/page.tsx");
    expect(fieldLogPage).toContain("FieldLogTabs");
    expect(fieldLogPage).toContain('count: "exact"');

    const fieldLogClient = readFile("src/components/field-log-client.tsx");
    expect(fieldLogClient).toContain("+ Log Field Activity");

    const debriefsPanel = readFile("src/components/shift-debriefs-panel.tsx");
    expect(debriefsPanel).toContain("+ Log Shift Debrief");
    expect(debriefsPanel).toContain("Showing latest");

    const callingHub = readFile("src/components/calling-hub-client.tsx");
    expect(callingHub).toContain("+ New Session");
    expect(callingHub).toContain("+ New Script");
    expect(callingHub).toContain("htmlFor=");

    const adminConsole = readFile("src/components/admin-console.tsx");
    expect(adminConsole).toContain("+ New Organization");
    expect(adminConsole).toContain("Show more organizations");
  });

  it("enhances Overview, Check-In, People, Team, Public Org Events, and Supporter Portal (/me)", () => {
    const overview = readFile("src/app/app/[orgSlug]/page.tsx");
    expect(overview).toContain("CopyPublicUrlButton");
    expect(overview).toContain("View Public Page");
    expect(overview).toContain("?tab=debriefs");

    const checkin = readFile("src/components/event-checkin-roster.tsx");
    expect(checkin).toContain("+ Add Walk-In");
    expect(checkin).toContain("formatPhoneDisplay");
    expect(checkin).toContain("formatTimezoneLabel");

    const people = readFile("src/components/org-people-manager.tsx");
    expect(people).toContain("formatPhoneDisplay");
    expect(people).toContain("formatShortDate");
    expect(people).toContain("formatPipelineStageLabel");
    expect(people).toContain("Clear all filters");

    const members = readFile("src/components/org-members-manager.tsx");
    expect(members).toContain("Show more members");

    const publicOrgPage = readFile("src/app/[orgSlug]/page.tsx");
    expect(publicOrgPage).toContain("PublicOrgEventsList");

    const publicEventsList = readFile(
      "src/components/public-org-events-list.tsx",
    );
    expect(publicEventsList).toContain("Show more events");

    const mePage = readFile("src/app/app/[orgSlug]/me/page.tsx");
    expect(mePage).toContain("confirmedForUpcomingRes");
    expect(mePage).toContain('count: "exact"');
    expect(mePage).toContain("Showing latest");
  });
});
