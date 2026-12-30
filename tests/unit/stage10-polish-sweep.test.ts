import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOutboxIcsAttachments } from "@/lib/email/ics";
import { renderFollowupEmailContent } from "@/lib/email/template-renderer";
import { renderWeeklyDigestEmail } from "@/lib/email/weekly-digest";

const ROOT = resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Stage 10 — Polish sweep", () => {
  it("gives every non-root page route a distinct metadata title", () => {
    const routesWithStaticTitle: Array<[string, string]> = [
      ["src/app/login/page.tsx", "Organizer Sign In"],
      ["src/app/me/page.tsx", "Volunteer Sign In"],
      ["src/app/get-started/page.tsx", "Get Started Free"],
      ["src/app/contact/page.tsx", "Contact"],
      ["src/app/docs/page.tsx", "Docs"],
      ["src/app/mfa/setup/page.tsx", "Set Up Authenticator App"],
      ["src/app/mfa/verify/page.tsx", "Verify Authenticator Code"],
      ["src/app/admin/page.tsx", "Operator Console"],
      ["src/app/app/page.tsx", "Your Workspaces"],
      ["src/app/app/[orgSlug]/page.tsx", "Overview"],
      ["src/app/app/[orgSlug]/events/page.tsx", "Events"],
      ["src/app/app/[orgSlug]/events/[eventId]/page.tsx", "Event Details"],
      ["src/app/app/[orgSlug]/people/page.tsx", "People"],
      ["src/app/app/[orgSlug]/people/[personId]/page.tsx", "Supporter Profile"],
      ["src/app/app/[orgSlug]/calling/page.tsx", "Calling"],
      ["src/app/app/[orgSlug]/calling/[sessionId]/page.tsx", "Calling Session"],
      ["src/app/app/[orgSlug]/field-log/page.tsx", "Field Log"],
      ["src/app/app/[orgSlug]/win-plan/page.tsx", "Win Plan"],
      ["src/app/app/[orgSlug]/members/page.tsx", "Team"],
      ["src/app/app/[orgSlug]/settings/page.tsx", "Workspace Settings"],
      ["src/app/app/[orgSlug]/settings/emails/page.tsx", "Email Settings"],
      ["src/app/app/[orgSlug]/me/page.tsx", "Volunteer Portal"],
    ];

    const seenTitles = new Set<string>();
    for (const [relPath, expectedTitle] of routesWithStaticTitle) {
      const source = readRepoFile(relPath);
      expect(source, `${relPath} must export metadata`).toContain(
        "export const metadata: Metadata",
      );
      expect(source, `${relPath} must declare title "${expectedTitle}"`).toContain(
        `title: "${expectedTitle}"`,
      );
      expect(seenTitles.has(expectedTitle), `Duplicate title: ${expectedTitle}`).toBe(
        false,
      );
      seenTitles.add(expectedTitle);
    }

    // Dynamic public routes use generateMetadata.
    expect(readRepoFile("src/app/[orgSlug]/page.tsx")).toContain("generateMetadata");
    expect(readRepoFile("src/app/[orgSlug]/events/[eventId]/page.tsx")).toContain(
      "generateMetadata",
    );
  });

  it("removes unloaded font-black classes, defines --font-mono, and declares light-only color-scheme", () => {
    const homepage = readRepoFile("src/app/page.tsx");
    expect(homepage).not.toContain("font-black");
    expect(homepage).toContain("<TaroMark height={80}");
    expect(homepage).not.toContain("w-[4.3rem]");

    const globals = readRepoFile("src/app/globals.css");
    expect(globals).toContain("--font-mono:");
    expect(globals).toContain("color-scheme: light;");

    const layout = readRepoFile("src/app/layout.tsx");
    expect(layout).toContain('colorScheme: "light"');
  });

  it("ships a complete site.webmanifest with start_url, scope, description, and aligned icons", () => {
    const manifest = JSON.parse(readRepoFile("public/site.webmanifest")) as {
      name: string;
      short_name: string;
      description: string;
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };

    expect(manifest.name).toBe("Taro");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.map((i) => i.sizes)).toEqual([
      "192x192",
      "512x512",
      "512x512",
    ]);
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("humanizes error and 404 pages and unifies the address-privacy checkbox label", () => {
    const errorPage = readRepoFile("src/app/error.tsx");
    const notFoundPage = readRepoFile("src/app/not-found.tsx");
    expect(errorPage).toContain("We couldn&apos;t load this page");
    expect(notFoundPage).not.toContain("404 &middot; Not Found");
    expect(notFoundPage).not.toContain("organization isn&apos;t");
    expect(notFoundPage).toContain("We couldn&apos;t find that page");

    const createForm = readRepoFile("src/components/events-manager.tsx");
    const editForm = readRepoFile("src/components/event-detail-editor.tsx");
    const unifiedLabel =
      "Show street address publicly (uncheck to share only after";
    expect(createForm).toContain(unifiedLabel);
    expect(editForm).toContain(unifiedLabel);
  });

  it("humanizes CSV export filenames and documents headers", () => {
    const eventExport = readRepoFile(
      "src/app/api/orgs/[orgSlug]/events/[eventId]/export.csv/route.ts",
    );
    const peopleExport = readRepoFile(
      "src/app/api/orgs/[orgSlug]/people/export.csv/route.ts",
    );
    const fieldLogExport = readRepoFile(
      "src/app/api/orgs/[orgSlug]/field-log/export.csv/route.ts",
    );

    expect(eventExport).toContain("Event Roster CSV columns:");
    expect(eventExport).not.toContain("${guard.org.slug}-${eventId}-roster.csv");
    expect(peopleExport).toContain("Supporters CSV columns");
    expect(peopleExport).toContain("-supporters-${todayStr}.csv");
    expect(fieldLogExport).toContain("Field Log CSV columns:");
  });

  it("unifies ICS US spelling, Weekly Workspace Digest wording, and light-only email meta tags", () => {
    const attachments = buildOutboxIcsAttachments({
      kind: "shift_cancelled",
      icsMethod: "CANCEL",
      appBaseUrl: "http://localhost:3000",
      eventTitle: "Saturday Canvass",
      orgName: "Maple Valley Neighbors",
      shifts: [
        {
          shift_id: "11111111-1111-4111-8111-111111111111",
          sequence: 1,
          starts_at: "2027-05-01T14:00:00Z",
          ends_at: "2027-05-01T17:00:00Z",
        },
      ],
    });
    const icsText = Buffer.from(attachments[0]!.content, "base64").toString(
      "utf8",
    );
    expect(icsText).toContain("SUMMARY:Canceled: Saturday Canvass");
    expect(icsText).toContain("This shift has been canceled.");
    // RFC 5545 STATUS enum stays CANCELLED.
    expect(icsText).toContain("STATUS:CANCELLED\r\n");

    const followup = renderFollowupEmailContent({
      kind: "post_shift_thanks",
      orgName: "Maple Valley Neighbors",
      eventTitle: "Saturday Canvass",
      shiftTime: "Sat, May 1, 10:00 AM",
      recipientFirstName: "Ada",
      eventsUrl: "http://localhost:3000/maple-valley-neighbors",
      unsubscribeUrl: "http://localhost:3000/unsubscribe/tok",
    });
    expect(followup.html).toContain('<meta name="color-scheme" content="light only" />');

    const digest = renderWeeklyDigestEmail({
      orgName: "Maple Valley Neighbors",
      orgSlug: "maple-valley-neighbors",
      timeZone: "America/New_York",
      isoWeek: "2027-W18",
      dashboardUrl: "http://localhost:3000/app/maple-valley-neighbors",
      unsubscribeUrl: "http://localhost:3000/unsubscribe/digest/tok",
      winPlanSummary: null,
      stats: {
        aggregates: {
          today_date: "2027-05-01",
          totals: {
            volunteers_attended: 10,
            attempts: 100,
            contacts: 30,
            support_ids: 12,
          },
          calibration_totals: {
            attempts: 100,
            contacts: 30,
            support_ids: 12,
            contacts_with_volunteers: 30,
            volunteers_with_positive: 10,
          },
          rolling_14d: {
            contacts: 30,
            support_ids: 12,
            volunteers_attended_for_pace: 10,
          },
          underfilled_shifts: [],
          captain_candidate_count: 1,
          captain_candidates: [],
        },
        win_plan_configured: false,
        win_plan_settings: null,
        last_7d_field_log: {
          entries_count: 2,
          volunteers_attended: 10,
          attempts: 100,
          contacts: 30,
          support_ids: 12,
        },
        upcoming_7d: {
          events_count: 1,
          shift_count: 2,
          confirmed_rsvp_count: 5,
        },
      },
    });
    expect(digest.subject).toContain("Weekly Workspace Digest");
    expect(digest.html).toContain("Weekly Workspace Digest");
    expect(digest.html).toContain(
      "Unsubscribe from Weekly Workspace Digest emails",
    );
    expect(digest.html).toContain('<meta name="color-scheme" content="light only" />');
    expect(digest.html).not.toContain("event(s)");
    expect(digest.html).not.toContain("shift(s)");
  });
});
