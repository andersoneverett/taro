import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 4 — Loading states, query error states, cache dedupe, and empty states", () => {
  it("provides loading.tsx skeletons for all 17 authenticated and public route segments", () => {
    const loadingRoutes = [
      "src/app/app/loading.tsx",
      "src/app/admin/loading.tsx",
      "src/app/[orgSlug]/loading.tsx",
      "src/app/[orgSlug]/events/[eventId]/loading.tsx",
      "src/app/app/[orgSlug]/loading.tsx",
      "src/app/app/[orgSlug]/events/loading.tsx",
      "src/app/app/[orgSlug]/events/[eventId]/loading.tsx",
      "src/app/app/[orgSlug]/people/loading.tsx",
      "src/app/app/[orgSlug]/people/[personId]/loading.tsx",
      "src/app/app/[orgSlug]/calling/loading.tsx",
      "src/app/app/[orgSlug]/calling/[sessionId]/loading.tsx",
      "src/app/app/[orgSlug]/field-log/loading.tsx",
      "src/app/app/[orgSlug]/win-plan/loading.tsx",
      "src/app/app/[orgSlug]/members/loading.tsx",
      "src/app/app/[orgSlug]/me/loading.tsx",
      "src/app/app/[orgSlug]/settings/loading.tsx",
      "src/app/app/[orgSlug]/settings/emails/loading.tsx",
    ];

    for (const relPath of loadingRoutes) {
      expect(existsSync(path.join(ROOT, relPath)), `Missing ${relPath}`).toBe(true);
    }
  });

  it("deduplicates public org and event loaders with React cache() and surfaces queryError", () => {
    const publicPagesSrc = readFile("src/lib/public-pages.ts");

    expect(publicPagesSrc).toContain('import { cache } from "react"');
    expect(publicPagesSrc).toContain("export const loadPublicOrgPageData = cache(");
    expect(publicPagesSrc).toContain("export const loadPublicEventPageData = cache(");
    expect(publicPagesSrc).toContain("queryError");
  });

  it("renders QueryErrorState on server pages instead of silently falling back to empty lists", () => {
    const pagesWithErrorState = [
      "src/app/[orgSlug]/page.tsx",
      "src/app/[orgSlug]/events/[eventId]/page.tsx",
      "src/app/admin/page.tsx",
      "src/app/app/[orgSlug]/page.tsx",
      "src/app/app/[orgSlug]/events/page.tsx",
      "src/app/app/[orgSlug]/events/[eventId]/page.tsx",
      "src/app/app/[orgSlug]/people/page.tsx",
      "src/app/app/[orgSlug]/calling/page.tsx",
      "src/app/app/[orgSlug]/members/page.tsx",
      "src/app/app/[orgSlug]/field-log/page.tsx",
      "src/app/app/[orgSlug]/me/page.tsx",
    ];

    for (const relPath of pagesWithErrorState) {
      const src = readFile(relPath);
      expect(src, `${relPath} should render QueryErrorState`).toContain("<QueryErrorState");
    }
  });

  it("provides actionable empty states on Calling hub and Workspace Overview", () => {
    const callingSrc = readFile("src/components/calling-hub-client.tsx");
    const overviewSrc = readFile("src/app/app/[orgSlug]/page.tsx");

    expect(callingSrc).toContain("Create a calling session");
    expect(callingSrc).toContain("Create a call script");
    expect(overviewSrc).toContain(
      "Volunteers who check in to 2 or more shifts appear here as potential shift captains.",
    );
    expect(overviewSrc).toContain("Field activity logged so far:");
  });
});
