import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  humanizeApiError,
  humanizeZodError,
  mapPostgresError,
} from "@/lib/api/errors";
import {
  formatActivityStatusLabel,
  formatActivityTypeLabel,
  formatCallDispositionLabel,
  formatEventStatusLabel,
  formatEventTypeLabel,
  formatEventVisibilityLabel,
  formatLocationTypeLabel,
  formatMemberRoleLabel,
  formatOrgStatusLabel,
  formatPipelineStageLabel,
  formatRsvpStatusLabel,
  formatSessionStatusLabel,
  formatSessionTypeLabel,
  formatShiftStatusLabel,
  formatTimezoneLabel,
  pluralize,
} from "@/lib/ui/format";

describe("Stage 2: Human errors and label maps", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("2.1 Error contract (src/lib/api/errors.ts)", () => {
    it("maps known Postgres error codes to human sentences and logs raw error", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const notFound = mapPostgresError(
        { code: "P0002", message: "relation people_org_fk not found" },
        { route: "test.route" },
      );
      expect(notFound.status).toBe(404);
      expect(notFound.error).not.toContain("people_org_fk");
      expect(errorSpy).toHaveBeenCalled();

      const conflict = mapPostgresError(
        { code: "23505", message: "duplicate key value violates unique constraint" },
        { route: "test.route" },
      );
      expect(conflict.status).toBe(409);
      expect(conflict.error).not.toContain("unique constraint");
    });

    it("falls through unknown errors to a generic human sentence and logs raw details", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const unknownPg = mapPostgresError(
        { code: "99999", message: "internal_secret_column_boom" },
        { route: "test.unknown" },
      );
      expect(unknownPg.status).toBe(500);
      expect(unknownPg.error).not.toContain("internal_secret_column_boom");
      expect(errorSpy).toHaveBeenCalled();

      const unhandled = humanizeApiError(new Error("raw_stack_trace_leak"), {
        route: "test.unhandled",
      });
      expect(unhandled.status).toBe(500);
      expect(unhandled.error).not.toContain("raw_stack_trace_leak");
    });

    it("replaces raw Zod default messages with human sentences", () => {
      const schema = z.object({ phone_number: z.string() });
      const parsed = schema.safeParse({});
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const msg = humanizeZodError(parsed.error);
        expect(msg).not.toMatch(/^Required$/i);
        expect(msg).not.toMatch(/Expected string/i);
        expect(msg).toContain("phone number");
      }
    });
  });

  describe("2.2 Label maps & timezone labels (src/lib/ui/format.ts)", () => {
    it("formats all enum values cleanly using US spelling", () => {
      expect(formatEventTypeLabel("phonebank")).toBe("Phonebank");
      expect(formatLocationTypeLabel("in_person")).toBe("In Person");
      expect(formatEventVisibilityLabel("unlisted")).toBe("Unlisted (link only)");
      expect(formatEventStatusLabel("cancelled")).toBe("Canceled");
      expect(formatShiftStatusLabel("cancelled")).toBe("Canceled");
      expect(formatRsvpStatusLabel("cancelled")).toBe("Canceled");
      expect(formatRsvpStatusLabel("no_show")).toBe("No-Show");
      expect(formatSessionStatusLabel("open")).toBe("Open");
      expect(formatSessionTypeLabel("call_time")).toBe("Candidate Call Time");
      expect(formatMemberRoleLabel("platform_admin")).toBe("Platform Admin");
      expect(formatOrgStatusLabel("suspended")).toBe("Suspended");
      expect(formatPipelineStageLabel("leader")).toBe("Captain / Leader");
      expect(formatCallDispositionLabel("do_not_call")).toBe("Do not call");
      expect(formatActivityTypeLabel("yard_sign")).toBe("Yard Sign");
      expect(formatActivityStatusLabel("cancelled")).toBe("Canceled");
    });

    it("formats common IANA timezones to friendly names", () => {
      expect(formatTimezoneLabel("America/New_York")).toBe("Eastern Time (ET)");
      expect(formatTimezoneLabel("America/Los_Angeles")).toBe("Pacific Time (PT)");
      expect(formatTimezoneLabel("America/Chicago")).toBe("Central Time (CT)");
    });

    it("pluralizes nouns properly", () => {
      expect(pluralize(1, "shift")).toBe("shift");
      expect(pluralize(0, "shift")).toBe("shifts");
      expect(pluralize(3, "shift")).toBe("shifts");
    });
  });
});
