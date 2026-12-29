import { afterEach, describe, expect, it, vi } from "vitest";
import { humanizeZodError } from "@/lib/api/errors";
import {
  decodeAndValidateCsvBytes,
  importFilenameSchema,
  mapImportRpcError,
  mapMergeRpcError,
  MAX_IMPORT_CSV_BYTES,
  mergePeopleSchema,
  normalizeImportRow,
  normalizePhoneToE164,
  parseCsvRfc4180,
  parseImportOptOutFlag,
  splitImportTextArray,
  withTransientPgRetry,
} from "@/lib/people/csv-import";

describe("Batch C3a Stage C3a-2: CSV Import & Merge Helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("decodeAndValidateCsvBytes", () => {
    it("strips UTF-8 BOM and accepts valid UTF-8 text", () => {
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      const content = Buffer.from("email,first_name\na@example.com,Ada\n", "utf8");
      const res = decodeAndValidateCsvBytes(Buffer.concat([bom, content]));
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.text.startsWith("\uFEFF")).toBe(false);
        expect(res.text).toBe("email,first_name\na@example.com,Ada\n");
      }
    });

    it("rejects files over 2 MiB with 413 file_too_large", () => {
      const oversized = new Uint8Array(MAX_IMPORT_CSV_BYTES + 1);
      oversized.fill(0x61); // 'a'
      const res = decodeAndValidateCsvBytes(oversized);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(413);
        expect(res.code).toBe("file_too_large");
      }
    });

    it("rejects invalid UTF-8 byte sequences with 400 invalid_encoding", () => {
      const badUtf8 = new Uint8Array([0xff, 0xfe, 0x80, 0x81]);
      const res = decodeAndValidateCsvBytes(badUtf8);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBe("invalid_encoding");
      }
    });

    it("rejects binary/NUL bytes with 400 binary_file", () => {
      const withNul = Buffer.from("email,name\na@example.com,A\x00B", "utf8");
      const res = decodeAndValidateCsvBytes(withNul);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBe("binary_file");
      }
    });
  });

  describe("parseCsvRfc4180", () => {
    it("parses quoted commas, multi-line notes, escaped quotes, BOM, and CRLF/LF", () => {
      const csv =
        '\uFEFFemail,first_name,notes\r\n' +
        'ada@example.com,Ada,"Line 1, with ""quotes""\r\nLine 2"\r\n' +
        'grace@example.com,Grace,"Simple, note"\n\n';
      const res = parseCsvRfc4180(csv);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.headers).toEqual(["email", "first_name", "notes"]);
        expect(res.records).toEqual([
          {
            email: "ada@example.com",
            first_name: "Ada",
            notes: 'Line 1, with "quotes"\r\nLine 2',
          },
          {
            email: "grace@example.com",
            first_name: "Grace",
            notes: "Simple, note",
          },
        ]);
      }
    });

    it("handles header-only CSV as 0 data records", () => {
      const res = parseCsvRfc4180("email,first_name,last_name\r\n");
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.headers).toEqual(["email", "first_name", "last_name"]);
        expect(res.records).toEqual([]);
      }
    });

    it("rejects empty CSV and malformed quotes without echoing raw cell contents", () => {
      const empty = parseCsvRfc4180("   \r\n  ");
      expect(empty.ok).toBe(false);
      if (!empty.ok) {
        expect(empty.status).toBe(400);
        expect(empty.code).toBe("malformed_csv");
      }

      const secret = "SECRET_CELL_VALUE_12345";
      const unclosed = parseCsvRfc4180(`email,notes\na@example.com,"${secret}`);
      expect(unclosed.ok).toBe(false);
      if (!unclosed.ok) {
        expect(unclosed.status).toBe(400);
        expect(unclosed.code).toBe("malformed_csv");
        expect(unclosed.error).not.toContain(secret);
      }
    });

    it("rejects CSVs with more than 2,000 data rows", () => {
      const lines = ["email,first_name,last_name"];
      for (let i = 0; i < 2001; i += 1) {
        lines.push(`u${i}@example.com,First,Last`);
      }
      const res = parseCsvRfc4180(lines.join("\n"));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.code).toBe("row_limit_exceeded");
      }
    });

    it("rejects CSV text exceeding 2 MiB with 413 file_too_large", () => {
      const big = `email,notes\na@example.com,${"x".repeat(MAX_IMPORT_CSV_BYTES)}`;
      const res = parseCsvRfc4180(big);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(413);
        expect(res.code).toBe("file_too_large");
      }
    });
  });

  describe("Row normalization", () => {
    it("normalizes US and international phones and flags invalid non-empty values", () => {
      expect(normalizePhoneToE164(null)).toEqual({ ok: true, value: null });
      expect(normalizePhoneToE164("   ")).toEqual({ ok: true, value: null });
      expect(normalizePhoneToE164("(202) 555-0123")).toEqual({
        ok: true,
        value: "+12025550123",
      });
      expect(normalizePhoneToE164("1-202-555-0123")).toEqual({
        ok: true,
        value: "+12025550123",
      });
      expect(normalizePhoneToE164("'+442079460958")).toEqual({
        ok: true,
        value: "+442079460958",
      });
      expect(normalizePhoneToE164("not-a-phone")).toEqual({
        ok: false,
        code: "invalid_phone",
      });
      expect(normalizePhoneToE164("+12025550123;99")).toEqual({
        ok: false,
        code: "invalid_phone",
      });
    });

    it("splits semicolon/pipe arrays, lowercases, deduplicates, and enforces max count", () => {
      expect(splitImportTextArray("Canvass; Phonebank | canvass", 20)).toEqual({
        items: ["canvass", "phonebank"],
        invalid: false,
      });
      expect(splitImportTextArray("a;b;c", 2)).toEqual({
        items: [],
        invalid: true,
      });
      expect(splitImportTextArray("x".repeat(41), 20)).toEqual({
        items: [],
        invalid: true,
      });
    });

    it("parses one-way truthy opt-out flags conservatively", () => {
      for (const truthy of [true, 1, "true", "TRUE", " 1 ", "yes", "Y"]) {
        expect(parseImportOptOutFlag(truthy)).toBe(true);
      }
      for (const falsy of [false, 0, "", "false", "no", "n", "maybe", null, undefined]) {
        expect(parseImportOptOutFlag(falsy)).toBe(false);
      }
    });

    it("strips control characters and redacts invalid phone values to a sentinel", () => {
      const normalized = normalizeImportRow({
        email: "  USER@Example.COM ",
        first_name: "Ada\tLovelace\r",
        last_name: "Byron",
        phone: "secret-bad-555",
        skills: "Door Knock; Data | door knock",
        notes: "Line 1\r\nLine 2\twith\x00ctrl",
        do_not_contact: "yes",
        broadcast_opt_out: "false",
      });
      expect(normalized.meta.phoneInvalid).toBe(true);
      expect(normalized.row.email).toBe("user@example.com");
      expect(normalized.row.first_name).toBe("AdaLovelace");
      expect(normalized.row.phone).toBe("invalid");
      expect(normalized.row.skills).toEqual(["door knock", "data"]);
      expect(normalized.row.notes).toBe("Line 1\nLine 2withctrl");
      expect(normalized.row.do_not_contact).toBe(true);
      expect(normalized.row.broadcast_opt_out).toBe(false);
    });
  });

  describe("Zod v4 validation schemas", () => {
    const idA = "11111111-1111-4111-8111-111111111111";
    const idB = "22222222-2222-4222-8222-222222222222";

    it("validates filename constraints strictly", () => {
      expect(importFilenameSchema.safeParse("supporters.csv").success).toBe(true);
      expect(importFilenameSchema.safeParse("").success).toBe(false);
      expect(importFilenameSchema.safeParse("a".repeat(121)).success).toBe(false);
      expect(importFilenameSchema.safeParse("../bad.csv").success).toBe(false);
      expect(importFilenameSchema.safeParse("bad\\name.csv").success).toBe(false);
      expect(importFilenameSchema.safeParse("bad\nname.csv").success).toBe(false);
    });

    it("enforces strict field_overrides allowlist and rejects self-merge", () => {
      const ok = mergePeopleSchema.safeParse({
        primary_person_id: idA,
        secondary_person_id: idB,
        field_overrides: {
          email: "secondary",
          phone: "primary",
          external_ids: { van: "secondary", actblue: "primary" },
        },
      });
      expect(ok.success).toBe(true);

      const selfMerge = mergePeopleSchema.safeParse({
        primary_person_id: idA,
        secondary_person_id: idA,
      });
      expect(selfMerge.success).toBe(false);

      const badDncOverride = mergePeopleSchema.safeParse({
        primary_person_id: idA,
        secondary_person_id: idB,
        field_overrides: { do_not_contact: "primary" },
      });
      expect(badDncOverride.success).toBe(false);
      if (!badDncOverride.success) {
        expect(humanizeZodError(badDncOverride.error)).not.toMatch(/Unrecognized key/i);
      }

      const badExtSystem = mergePeopleSchema.safeParse({
        primary_person_id: idA,
        secondary_person_id: idB,
        field_overrides: { external_ids: { hubspot: "primary" } },
      });
      expect(badExtSystem.success).toBe(false);
    });
  });

  describe("withTransientPgRetry & error mapping", () => {
    it("retries 40P01 and 40001 up to 2 times and succeeds when a retry passes", async () => {
      let calls = 0;
      const sleeps: number[] = [];
      const result = await withTransientPgRetry(
        async () => {
          calls += 1;
          if (calls === 1) return { data: null, error: { code: "40P01", message: "deadlock" } };
          if (calls === 2) return { data: null, error: { code: "40001", message: "serialization" } };
          return { data: { ok: true }, error: null };
        },
        { baseDelayMs: 10, jitterMs: 5, sleep: async (ms) => { sleeps.push(ms); } },
      );
      expect(calls).toBe(3);
      expect(sleeps).toHaveLength(2);
      expect(result.error).toBeNull();
    });

    it("stops after 2 retries on persistent 40P01 and does not retry non-transient errors", async () => {
      let deadlocks = 0;
      const exhausted = await withTransientPgRetry(
        async () => {
          deadlocks += 1;
          return { data: null, error: { code: "40P01", message: "deadlock" } };
        },
        { baseDelayMs: 1, jitterMs: 1, sleep: async () => {} },
      );
      expect(deadlocks).toBe(3);
      expect(exhausted.error?.code).toBe("40P01");

      let p0001Calls = 0;
      const nonRetryable = await withTransientPgRetry(
        async () => {
          p0001Calls += 1;
          return { data: null, error: { code: "P0001", message: "active_call_lease" } };
        },
        { sleep: async () => {} },
      );
      expect(p0001Calls).toBe(1);
      expect(nonRetryable.error?.code).toBe("P0001");
    });

    it("maps merge conflicts and import RPC errors to clean human sentences", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const lease = mapMergeRpcError(
        { code: "P0001", message: "active_call_lease" },
        "test.merge",
      );
      expect(lease.status).toBe(409);
      expect(lease.code).toBe("active_call_lease");
      expect(lease.error).toMatch(/call session/i);

      const dual = mapMergeRpcError(
        { code: "P0001", message: "dual_portal_accounts" },
        "test.merge",
      );
      expect(dual.status).toBe(409);
      expect(dual.code).toBe("dual_portal_accounts");
      expect(dual.error).toMatch(/portal accounts/i);

      const mismatch = mapMergeRpcError(
        { code: "P0001", message: "portal_email_mismatch" },
        "test.merge",
      );
      expect(mismatch.status).toBe(409);
      expect(mismatch.code).toBe("portal_email_mismatch");
      expect(mismatch.error).toMatch(/email address/i);

      const concurrency = mapImportRpcError(
        { code: "40P01", message: "deadlock detected on relation people" },
        "test.import",
      );
      expect(concurrency.status).toBe(409);
      expect(concurrency.code).toBe("concurrency_conflict");
      expect(concurrency.error).not.toContain("relation people");

      expect(errorSpy).toHaveBeenCalled();
    });
  });
});
