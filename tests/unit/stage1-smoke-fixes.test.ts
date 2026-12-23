import { afterEach, describe, expect, it, vi } from "vitest";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";
import {
  getFromAddress,
  isEmailSenderConfigured,
  MissingEmailFromAddressError,
} from "@/lib/email/resend";
import {
  filterUpcomingPublicEvents,
  filterUpcomingPublicShifts,
} from "@/lib/public-pages";

describe("Stage 1 smoke-test fixes", () => {
  const originalEmailFrom = process.env.EMAIL_FROM_ADDRESS;

  afterEach(() => {
    if (originalEmailFrom === undefined) {
      delete process.env.EMAIL_FROM_ADDRESS;
    } else {
      process.env.EMAIL_FROM_ADDRESS = originalEmailFrom;
    }
    vi.restoreAllMocks();
  });

  describe("1.1 Turnstile sitekey guard", () => {
    it("rejects empty and placeholder sitekeys", () => {
      expect(isUsableTurnstileSiteKey("")).toBe(false);
      expect(isUsableTurnstileSiteKey("   ")).toBe(false);
      expect(isUsableTurnstileSiteKey("replace_with_site_key")).toBe(false);
      expect(isUsableTurnstileSiteKey("replace-with-site-key")).toBe(false);
      expect(isUsableTurnstileSiteKey("local_dev_turnstile_site_key")).toBe(
        false,
      );
    });

    it("accepts Cloudflare test and production sitekeys", () => {
      expect(isUsableTurnstileSiteKey("1x00000000000000000000AA")).toBe(true);
      expect(isUsableTurnstileSiteKey("0x4AAAAAAAbCdEfGhIjKlMnO")).toBe(true);
    });
  });

  describe("1.2 Public page ended shift and event filtering", () => {
    const nowMs = Date.parse("2026-06-10T15:00:00.000Z");

    it("filters out ended shifts", () => {
      const shifts = [
        { id: "past", ends_at: "2026-06-10T14:59:59.000Z", status: "active" },
        { id: "exact", ends_at: "2026-06-10T15:00:00.000Z", status: "active" },
        { id: "future", ends_at: "2026-06-11T17:00:00.000Z", status: "active" },
      ];
      expect(
        filterUpcomingPublicShifts(shifts, nowMs).map((s) => s.id),
      ).toEqual(["future"]);
    });

    it("excludes events whose shifts have all ended or are canceled", () => {
      const events = [
        {
          id: "past-only",
          shifts: [
            { id: "s1", ends_at: "2026-06-09T18:00:00.000Z", status: "active" },
          ],
        },
        {
          id: "canceled-only",
          shifts: [
            {
              id: "s2",
              ends_at: "2026-06-12T18:00:00.000Z",
              status: "cancelled",
            },
          ],
        },
        {
          id: "mixed",
          shifts: [
            { id: "s3", ends_at: "2026-06-09T18:00:00.000Z", status: "active" },
            { id: "s4", ends_at: "2026-06-12T18:00:00.000Z", status: "active" },
          ],
        },
      ];

      const filtered = filterUpcomingPublicEvents(events, nowMs);
      expect(filtered.map((e) => e.id)).toEqual(["mixed"]);
      expect(filtered[0]?.shifts.map((s) => s.id)).toEqual(["s4"]);
    });
  });

  describe("1.4 Strict EMAIL_FROM_ADDRESS sender", () => {
    it("throws MissingEmailFromAddressError when EMAIL_FROM_ADDRESS is unset", () => {
      delete process.env.EMAIL_FROM_ADDRESS;
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      expect(isEmailSenderConfigured()).toBe(false);
      expect(() => getFromAddress("http://localhost:3000")).toThrow(
        MissingEmailFromAddressError,
      );
      expect(errorSpy).toHaveBeenCalled();
    });

    it("never falls back to noreply@example.com or localhost", () => {
      process.env.EMAIL_FROM_ADDRESS = "Taro <noreply@example.com>";
      vi.spyOn(console, "error").mockImplementation(() => {});

      expect(isEmailSenderConfigured()).toBe(false);
      expect(() => getFromAddress("https://taro.app")).toThrow(
        MissingEmailFromAddressError,
      );

      process.env.EMAIL_FROM_ADDRESS = "Taro <noreply@localhost>";
      expect(isEmailSenderConfigured()).toBe(false);
      expect(() => getFromAddress("https://taro.app")).toThrow(
        MissingEmailFromAddressError,
      );
    });

    it("returns a valid configured EMAIL_FROM_ADDRESS", () => {
      process.env.EMAIL_FROM_ADDRESS = "Taro <noreply@taro.org>";
      expect(isEmailSenderConfigured()).toBe(true);
      expect(getFromAddress("http://localhost:3000")).toBe(
        "Taro <noreply@taro.org>",
      );
    });
  });
});
