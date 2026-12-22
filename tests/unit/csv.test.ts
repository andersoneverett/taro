import { describe, expect, it } from "vitest";
import {
  buildCsvDownloadHeaders,
  formatCsvCell,
  neutralizeCsvFormula,
  sanitizeCsvFilename,
  serializeCsv,
} from "@/lib/csv";

describe("E.164-safe CSV formula neutralization & download headers", () => {
  it("exempts exact untrimmed E.164 phone numbers", () => {
    expect(neutralizeCsvFormula("+12025550123")).toBe("+12025550123");
    expect(neutralizeCsvFormula("+442079460958")).toBe("+442079460958");
    expect(neutralizeCsvFormula("+1234567")).toBe("+1234567");
  });

  it("neutralizes formula triggers, non-E.164 '+' values, and leading whitespace before triggers or tabs/CR", () => {
    expect(neutralizeCsvFormula("=1+1")).toBe("'=1+1");
    expect(neutralizeCsvFormula("+1+1")).toBe("'+1+1");
    expect(neutralizeCsvFormula("-5+10")).toBe("'-5+10");
    expect(neutralizeCsvFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutralizeCsvFormula("\tcmd")).toBe("'\tcmd");
    expect(neutralizeCsvFormula("\rcmd")).toBe("'\rcmd");
    expect(neutralizeCsvFormula("  \tfoo")).toBe("'  \tfoo");
    expect(neutralizeCsvFormula("  \rfoo")).toBe("'  \rfoo");
    expect(neutralizeCsvFormula(" =1+1")).toBe("' =1+1");
    expect(neutralizeCsvFormula("\u00A0=cmd")).toBe("'\u00A0=cmd");

    // Leading whitespace before valid E.164 MUST STILL be neutralized!
    expect(neutralizeCsvFormula(" +12025550123")).toBe("' +12025550123");
    expect(neutralizeCsvFormula("+12025550123 ")).toBe("'+12025550123 ");

    // Non-E.164 '+' strings MUST be neutralized!
    expect(neutralizeCsvFormula("+123")).toBe("'+123");
    expect(neutralizeCsvFormula("+0123456789")).toBe("'+0123456789");
    expect(neutralizeCsvFormula("+12025550123=SUM(A1)")).toBe("'+12025550123=SUM(A1)");

    // Ordinary text remains untouched.
    expect(neutralizeCsvFormula("Jane Doe")).toBe("Jane Doe");
    expect(neutralizeCsvFormula("  Hello")).toBe("  Hello");
  });

  it("formats cells with RFC 4180 quoting and CRLF line endings", () => {
    expect(formatCsvCell(null)).toBe("");
    expect(formatCsvCell(undefined)).toBe("");
    expect(formatCsvCell(true)).toBe("true");
    expect(formatCsvCell('Doe, "Jane"')).toBe('"Doe, ""Jane"""');
    expect(formatCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");

    const csv = serializeCsv(
      ["name", "phone", "note"],
      [
        ["Jane Doe", "+12025550123", "=1+1"],
        ["Bob, Jr.", " +12025550123", "line1\nline2"],
      ],
    );
    expect(csv).toBe(
      'name,phone,note\r\nJane Doe,+12025550123,\'=1+1\r\n"Bob, Jr.",\' +12025550123,"line1\nline2"\r\n',
    );
  });

  it("sanitizes filenames and emits safe CSV download headers", () => {
    expect(sanitizeCsvFilename('my org/event"2026\r\n.csv')).toBe("my-org-event-2026.csv");
    expect(sanitizeCsvFilename("///")).toBe("export.csv");
    expect(sanitizeCsvFilename("roster")).toBe("roster.csv");

    const headers = buildCsvDownloadHeaders('bad name; "x".csv') as Record<string, string>;
    expect(headers["Content-Type"]).toBe("text/csv; charset=utf-8");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Content-Disposition"]).toBe('attachment; filename="bad-name-x.csv"');
  });
});
