"use client";

import { useState, type ChangeEvent } from "react";

export interface ImportHistoryRow {
  id: string;
  filename: string;
  conflict_mode: string;
  default_source_code: string | null;
  total_rows: number;
  created_count: number;
  merged_count: number;
  skipped_count: number;
  error_count: number;
  row_errors: Array<{ row: number; field: string; code: string }>;
  created_at: string;
}

interface PreviewSummary {
  advisory: true;
  headers: string[];
  total_rows: number;
  would_create_count: number;
  would_merge_count: number;
  would_skip_count: number;
  error_count: number;
  opt_out_updates_count: number;
  row_errors: Array<{ row: number; field: string; code: string }>;
}

interface PeopleImportWizardProps {
  orgSlug: string;
  isAdmin: boolean;
  canAccessFinancials: boolean;
  canWrite: boolean;
  isSuspended: boolean;
  isReadOnlyPlatformAdmin: boolean;
  tags: Array<{ id: string; name: string; color: string }>;
  initialImports: ImportHistoryRow[];
}

const TARGET_COLUMN_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "Ignore column" },
  { value: "email", label: "Email (required)" },
  { value: "first_name", label: "First Name" },
  { value: "last_name", label: "Last Name" },
  { value: "phone", label: "Phone" },
  { value: "ward_precinct", label: "Ward / Precinct" },
  { value: "preferred_language", label: "Preferred Language" },
  { value: "skills", label: "Skills (; or | separated)" },
  { value: "availability", label: "Availability (; or | separated)" },
  { value: "interests", label: "Interests (; or | separated)" },
  { value: "preferred_contact_method", label: "Preferred Contact Method" },
  { value: "source_code", label: "Source Code" },
  { value: "external_system", label: "External System" },
  { value: "external_id", label: "External ID" },
  { value: "do_not_contact", label: "Do Not Contact" },
  { value: "do_not_call", label: "Do Not Call" },
  { value: "reminders_opt_out", label: "Reminders Opt-Out" },
  { value: "broadcast_opt_out", label: "Broadcast Opt-Out" },
  { value: "notes", label: "Notes" },
];

const HEADER_AUTO_MAP: Record<string, string> = {
  email: "email",
  "email address": "email",
  email_address: "email",
  first_name: "first_name",
  "first name": "first_name",
  firstname: "first_name",
  last_name: "last_name",
  "last name": "last_name",
  lastname: "last_name",
  phone: "phone",
  "phone number": "phone",
  phone_number: "phone",
  mobile: "phone",
  ward_precinct: "ward_precinct",
  "ward precinct": "ward_precinct",
  preferred_language: "preferred_language",
  language: "preferred_language",
  skills: "skills",
  availability: "availability",
  interests: "interests",
  preferred_contact_method: "preferred_contact_method",
  source_code: "source_code",
  source: "source_code",
  external_system: "external_system",
  external_id: "external_id",
  do_not_contact: "do_not_contact",
  dnc: "do_not_contact",
  do_not_call: "do_not_call",
  reminders_opt_out: "reminders_opt_out",
  broadcast_opt_out: "broadcast_opt_out",
  notes: "notes",
};

const CONFLICT_MODE_LABELS: Record<string, string> = {
  merge_fill_blanks: "Merge (fill blanks)",
  skip_existing: "Skip existing",
  merge_overwrite_profile: "Overwrite profile",
};

function parseFirstCsvHeaderLine(text: string): string[] {
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const headers: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      headers.push(field.trim());
      field = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      headers.push(field.trim());
      return headers.filter((h) => h.length > 0);
    }
    field += ch;
  }
  if (field.trim() || headers.length > 0) {
    headers.push(field.trim());
  }
  return headers.filter((h) => h.length > 0);
}

export function PeopleImportWizard({
  orgSlug,
  isAdmin,
  canAccessFinancials,
  canWrite,
  isSuspended,
  isReadOnlyPlatformAdmin,
  tags,
  initialImports,
}: PeopleImportWizardProps) {
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [conflictMode, setConflictMode] = useState<
    "merge_fill_blanks" | "skip_existing" | "merge_overwrite_profile"
  >("merge_fill_blanks");
  const [defaultSourceCode, setDefaultSourceCode] = useState("");
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  const [preview, setPreview] = useState<PreviewSummary | null>(null);
  const [commitResult, setCommitResult] = useState<ImportHistoryRow | null>(null);
  const [imports, setImports] = useState<ImportHistoryRow[]>(initialImports);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function resetIdempotencyAndPreview() {
    setPreview(null);
    setCommitResult(null);
    setIdempotencyKey("");
    setError(null);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] ?? null;
    resetIdempotencyAndPreview();
    setFile(selected);
    setHeaders([]);
    setMapping({});
    if (!selected) return;

    try {
      const sample = await selected.slice(0, 65536).text();
      const parsedHeaders = parseFirstCsvHeaderLine(sample);
      setHeaders(parsedHeaders);
      const autoMap: Record<string, string> = {};
      const used = new Set<string>();
      for (const h of parsedHeaders) {
        const matched = HEADER_AUTO_MAP[h.toLowerCase()];
        if (matched && !used.has(matched)) {
          autoMap[h] = matched;
          used.add(matched);
        } else {
          autoMap[h] = "";
        }
      }
      setMapping(autoMap);
    } catch {
      setError("Could not read column headers from the selected file.");
    }
  }

  function buildFormData(includeIdempotencyKey: boolean): FormData {
    const fd = new FormData();
    if (file) fd.append("file", file);
    fd.append("filename", file?.name ?? "import.csv");
    fd.append("conflict_mode", conflictMode);
    if (defaultSourceCode.trim()) {
      fd.append("default_source_code", defaultSourceCode.trim());
    }
    if (selectedTagIds.length > 0) {
      fd.append("applied_tag_ids", JSON.stringify(selectedTagIds));
    }
    const cleanMapping: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(mapping)) {
      if (v) cleanMapping[k] = v;
    }
    if (Object.keys(cleanMapping).length > 0) {
      fd.append("column_mapping", JSON.stringify(cleanMapping));
    }
    if (includeIdempotencyKey) {
      const key =
        idempotencyKey ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `imp-${Date.now()}`);
      setIdempotencyKey(key);
      fd.append("idempotency_key", key);
    }
    return fd;
  }

  async function handlePreview() {
    if (!file || !canWrite) return;
    setBusy("preview");
    setError(null);
    setCommitResult(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/import/preview`, {
        method: "POST",
        body: buildFormData(false),
      });
      const data = (await res.json()) as PreviewSummary & { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not preview this CSV file.");
        return;
      }
      setPreview(data);
    } catch {
      setError("Network error while previewing CSV.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCommit() {
    if (!file || !canWrite) return;
    setBusy("commit");
    setError(null);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/people/import`, {
        method: "POST",
        body: buildFormData(true),
      });
      const data = (await res.json()) as {
        import?: ImportHistoryRow;
        error?: string;
      };
      if (!res.ok || !data.import) {
        setError(data.error ?? "Could not complete this import.");
        return;
      }
      setCommitResult(data.import);
      setPreview(null);
      setIdempotencyKey("");

      const histRes = await fetch(`/api/orgs/${orgSlug}/people/imports?limit=25`);
      if (histRes.ok) {
        const histData = (await histRes.json()) as {
          imports?: ImportHistoryRow[];
        };
        if (histData.imports) setImports(histData.imports);
      }
    } catch {
      setError("Network error while importing CSV.");
    } finally {
      setBusy(null);
    }
  }

  function toggleTag(tagId: string) {
    resetIdempotencyAndPreview();
    setSelectedTagIds((prev) =>
      prev.includes(tagId)
        ? prev.filter((id) => id !== tagId)
        : prev.length < 20
          ? [...prev, tagId]
          : prev,
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-bold text-[var(--brand-ink)]">
          Import Supporters
        </h1>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          Upload a CSV spreadsheet (up to 2 MB and 2,000 rows) to add or update supporters. Every row needs an email address, and existing opt-outs are always preserved.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-4 py-3 text-xs text-[var(--brand-muted)]">
          <div>
            <p className="font-semibold text-[var(--brand-ink)]">
              Recommended columns
            </p>
            <p className="mt-0.5 font-mono text-[11px]">
              email, first_name, last_name, phone, ward_precinct, source_code, notes
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              const csv = [
                "email,first_name,last_name,phone,ward_precinct,source_code,notes",
                "alex@example.com,Alex,Rivera,+12025550142,Ward 3,door_knock,Interested in weekend shifts",
              ].join("\n");
              const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = url;
              link.download = "taro-supporters-template.csv";
              document.body.appendChild(link);
              link.click();
              link.remove();
              URL.revokeObjectURL(url);
            }}
            className="inline-flex min-h-[36px] shrink-0 items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Download CSV Template
          </button>
        </div>

        {isReadOnlyPlatformAdmin ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            CSV imports are disabled in read-only Platform Admin mode.
          </p>
        ) : isSuspended ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            This workspace is currently suspended and read-only.
          </p>
        ) : (
          <div className="mt-6 space-y-6">
            <div>
              <label
                htmlFor="import-csv-file"
                className="block text-xs font-semibold text-[var(--brand-ink)]"
              >
                CSV File
              </label>
              <input
                id="import-csv-file"
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                className="mt-1.5 block w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 py-2.5 text-sm file:mr-4 file:rounded-lg file:border-0 file:bg-[var(--brand-primary)] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white"
              />
            </div>

            {headers.length > 0 ? (
              <div className="space-y-2 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--brand-ink)]">
                    Map Columns
                  </h2>
                  <p className="text-xs text-[var(--brand-muted)]">
                    {canAccessFinancials
                      ? "External systems supported: van, action_network, actblue, ngp."
                      : "External systems supported: van, action_network (actblue & ngp require Call Time access with MFA)."}
                  </p>
                </div>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {headers.map((header) => (
                    <div
                      key={header}
                      className="rounded-xl border border-[var(--brand-border)] bg-white p-3"
                    >
                      <p className="truncate font-mono text-xs font-semibold text-[var(--brand-ink)]">
                        {header}
                      </p>
                      <select
                        aria-label={`Map column ${header}`}
                        value={mapping[header] ?? ""}
                        onChange={(e) => {
                          resetIdempotencyAndPreview();
                          setMapping((prev) => ({
                            ...prev,
                            [header]: e.target.value,
                          }));
                        }}
                        className="mt-1.5 min-h-[38px] w-full rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-2.5 text-xs focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
                      >
                        {TARGET_COLUMN_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <fieldset className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <legend className="px-1 text-xs font-bold text-[var(--brand-ink)] uppercase">
                  Conflict Mode
                </legend>
                <div className="mt-2 space-y-2 text-sm">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="radio"
                      name="conflict_mode"
                      value="merge_fill_blanks"
                      checked={conflictMode === "merge_fill_blanks"}
                      onChange={() => {
                        resetIdempotencyAndPreview();
                        setConflictMode("merge_fill_blanks");
                      }}
                      className="mt-1"
                    />
                    <span>
                      <strong>Merge (fill blanks)</strong>
                      <span className="block text-xs text-[var(--brand-muted)]">
                        Fill empty fields on matched supporters and append notes.
                      </span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="radio"
                      name="conflict_mode"
                      value="skip_existing"
                      checked={conflictMode === "skip_existing"}
                      onChange={() => {
                        resetIdempotencyAndPreview();
                        setConflictMode("skip_existing");
                      }}
                      className="mt-1"
                    />
                    <span>
                      <strong>Skip existing</strong>
                      <span className="block text-xs text-[var(--brand-muted)]">
                        Only create new supporters; opt-out flags are still enforced.
                      </span>
                    </span>
                  </label>
                  {isAdmin ? (
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="radio"
                        name="conflict_mode"
                        value="merge_overwrite_profile"
                        checked={conflictMode === "merge_overwrite_profile"}
                        onChange={() => {
                          resetIdempotencyAndPreview();
                          setConflictMode("merge_overwrite_profile");
                        }}
                        className="mt-1"
                      />
                      <span>
                        <strong>Merge (overwrite profile)</strong>
                        <span className="block text-xs text-[var(--brand-muted)]">
                          Admin with MFA only. Overwrites non-blank profile fields on matches.
                        </span>
                      </span>
                    </label>
                  ) : null}
                </div>
              </fieldset>

              <div className="space-y-4 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
                <div>
                  <label
                    htmlFor="import-source-code"
                    className="block text-xs font-semibold text-[var(--brand-ink)]"
                  >
                    Default Source Code (optional)
                  </label>
                  <input
                    id="import-source-code"
                    maxLength={64}
                    value={defaultSourceCode}
                    onChange={(e) => {
                      resetIdempotencyAndPreview();
                      setDefaultSourceCode(e.target.value);
                    }}
                    placeholder="csv_2026_fall"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3 text-sm focus:border-[var(--brand-primary)] focus:outline-none"
                  />
                </div>

                {tags.length > 0 ? (
                  <div>
                    <p className="text-xs font-semibold text-[var(--brand-ink)]">
                      Apply Tags (optional, max 20)
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {tags.map((tag) => {
                        const active = selectedTagIds.includes(tag.id);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => toggleTag(tag.id)}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                              active
                                ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                                : "border-[var(--brand-border-strong)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                            }`}
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: active ? "#FFFFFF" : tag.color }}
                              aria-hidden="true"
                            />
                            {tag.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950"
              >
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!file || busy !== null}
                onClick={handlePreview}
                className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--brand-border-strong)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
              >
                {busy === "preview" ? "Previewing..." : "Preview Import"}
              </button>
              <button
                type="button"
                disabled={!file || !preview || busy !== null}
                onClick={handleCommit}
                className="inline-flex min-h-[42px] items-center rounded-lg bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
              >
                {busy === "commit" ? "Importing..." : "Import Supporters"}
              </button>
            </div>

            {preview ? (
              <div className="space-y-3 rounded-2xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] p-5">
                <div>
                  <h2 className="text-sm font-bold text-[var(--brand-ink)]">
                    Import Preview ({preview.total_rows} rows)
                  </h2>
                  <p className="text-xs text-[var(--brand-muted)]">
                    Live counts may differ slightly at commit time if other updates happen concurrently.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">Create</p>
                    <p className="mt-1 text-xl font-bold text-emerald-800">{preview.would_create_count}</p>
                  </div>
                  <div className="rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">Merge</p>
                    <p className="mt-1 text-xl font-bold text-[var(--brand-primary)]">{preview.would_merge_count}</p>
                  </div>
                  <div className="rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">Skip</p>
                    <p className="mt-1 text-xl font-bold text-[var(--brand-ink)]">{preview.would_skip_count}</p>
                  </div>
                  <div className="rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">Opt-outs</p>
                    <p className="mt-1 text-xl font-bold text-amber-800">{preview.opt_out_updates_count}</p>
                  </div>
                  <div className="rounded-xl border border-[var(--brand-border)] bg-white p-3">
                    <p className="text-[11px] font-semibold text-[var(--brand-muted)] uppercase">Errors</p>
                    <p className="mt-1 text-xl font-bold text-red-800">{preview.error_count}</p>
                  </div>
                </div>
                {preview.row_errors.length > 0 ? (
                  <div className="max-h-48 overflow-auto rounded-xl border border-[var(--brand-border)] bg-white">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--brand-border)] bg-[var(--brand-canvas)]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">Row</th>
                          <th className="px-3 py-2 font-semibold">Field</th>
                          <th className="px-3 py-2 font-semibold">Code</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--brand-border)]">
                        {preview.row_errors.map((re, idx) => (
                          <tr key={`${re.row}-${re.field}-${idx}`}>
                            <td className="px-3 py-1.5 font-mono">{re.row}</td>
                            <td className="px-3 py-1.5 font-mono">{re.field}</td>
                            <td className="px-3 py-1.5 font-mono text-red-800">{re.code}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ) : null}

            {commitResult ? (
              <div
                role="status"
                className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950"
              >
                Import completed: <strong>{commitResult.created_count}</strong> created,{" "}
                <strong>{commitResult.merged_count}</strong> merged,{" "}
                <strong>{commitResult.skipped_count}</strong> skipped,{" "}
                <strong>{commitResult.error_count}</strong> errors.
              </div>
            ) : null}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Recent Imports
        </h2>
        {imports.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--brand-muted)]">
            No CSV imports have been run in this workspace yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-[var(--brand-border)] text-xs text-[var(--brand-muted)] uppercase">
                <tr>
                  <th className="py-2 pr-4 font-semibold">File</th>
                  <th className="py-2 pr-4 font-semibold">Mode</th>
                  <th className="py-2 pr-4 font-semibold">Created</th>
                  <th className="py-2 pr-4 font-semibold">Merged</th>
                  <th className="py-2 pr-4 font-semibold">Skipped</th>
                  <th className="py-2 pr-4 font-semibold">Errors</th>
                  <th className="py-2 font-semibold">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--brand-border)]">
                {imports.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs">{row.filename}</td>
                    <td className="py-2.5 pr-4 text-xs">
                      {CONFLICT_MODE_LABELS[row.conflict_mode] ?? row.conflict_mode}
                    </td>
                    <td className="py-2.5 pr-4 text-xs font-semibold text-emerald-800">
                      {row.created_count}
                    </td>
                    <td className="py-2.5 pr-4 text-xs font-semibold text-[var(--brand-primary)]">
                      {row.merged_count}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">{row.skipped_count}</td>
                    <td className="py-2.5 pr-4 text-xs text-red-800">
                      {row.error_count}
                    </td>
                    <td className="py-2.5 text-xs text-[var(--brand-muted)]">
                      {new Date(row.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
