import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getContrastRatio,
  hasAccessibleBrandSurfaceContrast,
} from "@/lib/ui/format";
import { brandColorSchema } from "@/lib/validation/org";

const ROOT = path.resolve(__dirname, "../..");

function readFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

function listTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listTsxFiles(full));
    } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("Stage 5 — Brand assets, color tokens, and WCAG contrast", () => {
  it("rebuilt logo and powered-by SVGs have outlined paths (zero <text>), transparent reversed backgrounds, and no deprecated mascot/root SVGs", () => {
    const svgFiles = [
      "public/brand/taro-logo-horizontal.svg",
      "public/brand/taro-logo-horizontal-reversed.svg",
      "public/brand/taro-logo-stacked.svg",
      "public/brand/taro-logo-stacked-reversed.svg",
      "public/brand/powered-by-taro-horizontal.svg",
      "public/brand/powered-by-taro-reversed.svg",
      "public/brand/powered-by-taro-stacked.svg",
    ];

    for (const relPath of svgFiles) {
      const svg = readFile(relPath);
      expect(svg, `${relPath} must not contain live <text> elements`).not.toContain("<text");
      expect(svg, `${relPath} must contain outlined <path> glyphs`).toContain("<path ");
    }

    // Reversed variants must not bake a solid purple background rectangle
    for (const rev of [
      "public/brand/taro-logo-horizontal-reversed.svg",
      "public/brand/taro-logo-stacked-reversed.svg",
      "public/brand/powered-by-taro-reversed.svg",
    ]) {
      const svg = readFile(rev);
      expect(svg, `${rev} must not bake a purple background rect`).not.toMatch(/<rect[^>]*fill="#(472F70|5B3E8C)"/i);
    }

    // Deprecated mascot/root SVGs removed from public/brand/
    expect(existsSync(path.join(ROOT, "public/brand/taro-mascot.svg"))).toBe(false);
    expect(existsSync(path.join(ROOT, "public/brand/taro-mascot-avatar.svg"))).toBe(false);
    expect(existsSync(path.join(ROOT, "public/brand/taro-root-mark.svg"))).toBe(false);
  });

  it("uses one --brand-* token vocabulary and zero purple-*/sky-* component utility classes", () => {
    const globalsCss = readFile("src/app/globals.css");
    expect(globalsCss).not.toContain("--taro-");
    expect(globalsCss).not.toContain("--brand-sage");
    expect(globalsCss).toContain("--brand-border-strong");

    const srcFiles = listTsxFiles(path.join(ROOT, "src"));
    for (const file of srcFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      expect(content, `${rel} should not use default purple-* classes`).not.toMatch(/\b(bg|text|border)-purple-\d+\b/);
      expect(content, `${rel} should not use default sky-* classes`).not.toMatch(/\b(bg|text|border)-sky-\d+\b/);
    }
  });

  it("homepage removes PoweredByTaro from its own footer and avoids purple-on-purple marks", () => {
    const home = readFile("src/app/page.tsx");
    expect(home).not.toContain("PoweredByTaro");
    expect(home).toContain('variant="stacked-reversed"');
  });

  it("enforces WCAG contrast floor on org brand_color and rejects pale/invisible colors", () => {
    expect(getContrastRatio("#5B3E8C", "#FFFFFF")).toBeGreaterThanOrEqual(7);
    expect(getContrastRatio("#2E6F5E", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(hasAccessibleBrandSurfaceContrast("#5B3E8C")).toBe(true);
    expect(hasAccessibleBrandSurfaceContrast("#2E6F5E")).toBe(true);
    expect(hasAccessibleBrandSurfaceContrast("#FFFFFF")).toBe(false);
    expect(hasAccessibleBrandSurfaceContrast("#F7F5FA")).toBe(false);
    expect(hasAccessibleBrandSurfaceContrast("#FDE047")).toBe(false);

    expect(brandColorSchema.safeParse("#5B3E8C").success).toBe(true);
    expect(brandColorSchema.safeParse("#FFFFFF").success).toBe(false);
    expect(brandColorSchema.safeParse("#F7F5FA").success).toBe(false);
  });
});
