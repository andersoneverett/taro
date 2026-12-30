const E164_EXACT_REGEX = /^\+[1-9]\d{6,14}$/;
const FORMULA_TRIGGER_REGEX =
  /^(?:[\s\u00A0]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[ \u00A0\f\v\n]*[\t\r])/;

export type CsvCellValue = string | number | boolean | null | undefined;

/**
 * Neutralizes spreadsheet formula injection by prefixing values that start
 * with `=`, `+`, `-`, `@`, full-width `＝`, `＋`, `－`, `＠`, `\t`, `\r`, or
 * leading whitespace (including `\n`) before those characters with a single
 * quote (`'`).
 *
 * Exact validated E.164 phone numbers (`^\+[1-9]\d{6,14}$`, checked against
 * the untrimmed input string) are exempted so `+12025550123` stays intact.
 */
export function neutralizeCsvFormula(value: string): string {
  if (E164_EXACT_REGEX.test(value)) {
    return value;
  }
  if (FORMULA_TRIGGER_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function formatCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  const raw = typeof value === "string" ? value : String(value);
  const safe = neutralizeCsvFormula(raw);
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<CsvCellValue>>,
): string {
  const lines = [headers, ...rows].map((row) =>
    row.map((cell) => formatCsvCell(cell)).join(","),
  );
  return `${lines.join("\r\n")}\r\n`;
}

export function sanitizeCsvFilename(raw: string): string {
  const withoutExt = raw.replace(/\.csv$/i, "");
  const cleaned = withoutExt
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 120);
  return cleaned ? `${cleaned}.csv` : "export.csv";
}

export function buildCsvDownloadHeaders(filename: string): HeadersInit {
  const safeName = sanitizeCsvFilename(filename);
  return {
    "Content-Type": "text/csv; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `attachment; filename="${safeName}"`,
  };
}
