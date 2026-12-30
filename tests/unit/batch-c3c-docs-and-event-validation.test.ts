import { describe, expect, it } from "vitest";
import { DOC_ENTRIES, loadDocBySlug } from "@/lib/docs";
import { buildContentSecurityPolicy } from "@/lib/security/csp";
import { patchEventSchema } from "@/lib/validation/event";
import { updateOrgSettingsSchema } from "@/lib/validation/org";

describe("Batch C3c-3: built-in /docs, CSP img-src, and server-managed media key guards", () => {
  it("loads and safely renders all 6 local Markdown docs with zero Notion links or script tags", async () => {
    expect(DOC_ENTRIES).toHaveLength(6);
    for (const entry of DOC_ENTRIES) {
      const loaded = await loadDocBySlug(entry.slug);
      expect(loaded).not.toBeNull();
      expect(loaded!.html.length).toBeGreaterThan(100);
      expect(loaded!.html.toLowerCase()).not.toContain("<script");
      expect(loaded!.html.toLowerCase()).not.toContain("notion.so");
    }
    const broadcastsDoc = await loadDocBySlug("broadcasts-and-limits");
    expect(broadcastsDoc!.html).toContain('href="/contact"');
    expect(await loadDocBySlug("../secret")).toBeNull();
  });

  it("allows valid accessibility fields and event_tags while ignoring hero_storage_key and logo_storage_key", () => {
    const parsedEvent = patchEventSchema.parse({
      accessibility_flags: ["wheelchair_accessible", "wheelchair_accessible", "spanish_bilingual"],
      accessibility_note: "  Step-free side entrance  ",
      event_tags: ["Weekend", "  Family Friendly ", "weekend"],
      hero_storage_key: "attacker/injected.webp",
    });

    expect(parsedEvent.accessibility_flags).toEqual([
      "wheelchair_accessible",
      "spanish_bilingual",
    ]);
    expect(parsedEvent.accessibility_note).toBe("Step-free side entrance");
    expect(parsedEvent.event_tags).toEqual(["weekend", "family-friendly"]);
    expect("hero_storage_key" in parsedEvent).toBe(false);

    const parsedSettings = updateOrgSettingsSchema.parse({
      name: "Test Campaign",
      brand_color: "#5B3E8C",
      timezone: "America/New_York",
      contact_email: "team@example.org",
      logo_storage_key: "attacker/logo.webp",
    });
    expect("logo_storage_key" in parsedSettings).toBe(false);
    expect(parsedSettings.logo_url).toBeUndefined();
  });

  it("includes NEXT_PUBLIC_SUPABASE_URL origin in CSP img-src for uploaded Storage media", () => {
    const localCsp = buildContentSecurityPolicy("abc123", {
      isDev: true,
      supabaseUrl: "http://127.0.0.1:54321",
    });
    expect(localCsp).toContain("img-src 'self' data: https: http://127.0.0.1:54321");
    expect(localCsp).toContain("http://127.0.0.1:54321");

    const prodCsp = buildContentSecurityPolicy("xyz789", {
      isDev: false,
      supabaseUrl: "https://myproj.supabase.co",
    });
    expect(prodCsp).toContain("https://myproj.supabase.co");
    expect(prodCsp).toContain("img-src");
  });
});
