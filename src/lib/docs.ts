import { readFile } from "node:fs/promises";
import path from "node:path";
import { cache } from "react";
import { renderSanitizedMarkdown } from "@/lib/markdown";

export interface DocMeta {
  slug: string;
  title: string;
  summary: string;
  filename: string;
}

export const DOC_ENTRIES: ReadonlyArray<DocMeta> = [
  {
    slug: "getting-started",
    title: "Getting Started",
    summary: "Launch your workspace, set branding, and publish your first event.",
    filename: "getting-started.md",
  },
  {
    slug: "events-and-shifts",
    title: "Events & Shifts",
    summary: "Recurring series, waitlists, hero images, accessibility, and host check-in.",
    filename: "events-and-shifts.md",
  },
  {
    slug: "people-and-segments",
    title: "People & Segments",
    summary: "CSV imports, duplicate merges, starter segments, and follow-up queues.",
    filename: "people-and-segments.md",
  },
  {
    slug: "calling-and-scripts",
    title: "Calling & Scripts",
    summary: "Run recruitment phonebanks, Call Time sessions, and organizer debriefs.",
    filename: "calling-and-scripts.md",
  },
  {
    slug: "broadcasts-and-limits",
    title: "Broadcasts & Limits",
    summary: "Send email updates, respect opt-outs, and understand beta caps.",
    filename: "broadcasts-and-limits.md",
  },
  {
    slug: "privacy-and-data",
    title: "Privacy & Data",
    summary: "Data isolation, image sanitization, exports, pause, and deletion.",
    filename: "privacy-and-data.md",
  },
];

export interface LoadedDoc {
  meta: DocMeta;
  html: string;
  prev: DocMeta | null;
  next: DocMeta | null;
}

const DOCS_DIR = path.join(process.cwd(), "content", "docs");

/**
 * Loads a local Markdown doc strictly from the DOC_ENTRIES allowlist
 * and sanitizes HTML via renderSanitizedMarkdown (no raw HTML injection).
 */
export const loadDocBySlug = cache(async (slug: string): Promise<LoadedDoc | null> => {
  const index = DOC_ENTRIES.findIndex((entry) => entry.slug === slug);
  if (index === -1) {
    return null;
  }
  const meta = DOC_ENTRIES[index]!;
  const filePath = path.join(DOCS_DIR, meta.filename);
  const rawMarkdown = await readFile(filePath, "utf8");
  // Allow same-origin internal doc links like (/contact) cleanly after strict sanitization.
  const html = await renderSanitizedMarkdown(rawMarkdown, {
    allowRelativePaths: true,
  });

  return {
    meta,
    html,
    prev: index > 0 ? DOC_ENTRIES[index - 1]! : null,
    next: index < DOC_ENTRIES.length - 1 ? DOC_ENTRIES[index + 1]! : null,
  };
});
