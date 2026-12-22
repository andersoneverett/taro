import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import "../stage2/helpers";
import {
  loadFieldLogBridgeData,
  resolveFieldLogPrefill,
} from "@/lib/field-log-bridge";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { todayInTimeZone } from "@/lib/win-plan";
import { loadWinPlanDashboardData } from "@/lib/win-plan-data";

describe("Stage A4 Check-in Bridge & Unsaved Overview Loader", () => {
  it("keeps unsaved Win Plan read-only (isDefault: true) and validates/ignores cross-org bridge params", async () => {
    const admin = createSupabaseAdminClient();
    const suffix = randomUUID().slice(0, 8);
    const orgAId = randomUUID();
    const orgBId = randomUUID();
    const evAId = randomUUID();
    const shiftAId = randomUUID();
    const evBId = randomUUID();
    const shiftBId = randomUUID();
    const adminEmail = `a4-admin-${suffix}@example.com`;

    const { data: createdUser, error: userErr } =
      await admin.auth.admin.createUser({
        email: adminEmail,
        email_confirm: true,
      });
    expect(userErr).toBeNull();
    const userId = createdUser.user!.id;

    try {
      await admin.from("orgs").insert([
        {
          id: orgAId,
          name: `Stage A4 Org A ${suffix}`,
          slug: `a4-org-a-${suffix}`,
          brand_color: "#5B3E8C",
          timezone: "America/New_York",
          status: "active",
        },
        {
          id: orgBId,
          name: `Stage A4 Org B ${suffix}`,
          slug: `a4-org-b-${suffix}`,
          brand_color: "#2E6F5E",
          timezone: "America/Los_Angeles",
          status: "active",
        },
      ]);

      await admin.from("memberships").insert({
        org_id: orgAId,
        user_id: userId,
        role: "admin",
      });

      // Shift starts at 2026-12-20T02:00:00Z, which is 2026-12-19 21:00 in America/New_York!
      const shiftStartIso = "2026-12-20T02:00:00.000Z";
      const shiftEndIso = "2026-12-20T04:00:00.000Z";

      await admin.from("events").insert([
        {
          id: evAId,
          org_id: orgAId,
          title: "Bridge Canvass A",
          description: "",
          event_type: "canvass",
          location_type: "in_person",
          address_text: "123 Main St",
          visibility: "public",
          status: "published",
        },
        {
          id: evBId,
          org_id: orgBId,
          title: "Cross-Org Event B",
          description: "",
          event_type: "canvass",
          location_type: "in_person",
          address_text: "999 Other St",
          visibility: "public",
          status: "published",
        },
      ]);

      await admin.from("shifts").insert([
        {
          id: shiftAId,
          org_id: orgAId,
          event_id: evAId,
          starts_at: shiftStartIso,
          ends_at: shiftEndIso,
          capacity: 10,
          status: "active",
        },
        {
          id: shiftBId,
          org_id: orgBId,
          event_id: evBId,
          starts_at: shiftStartIso,
          ends_at: shiftEndIso,
          capacity: 10,
          status: "active",
        },
      ]);

      // 1. Unsaved Win Plan returns isDefault: true without inserting any row.
      const wp = await loadWinPlanDashboardData(orgAId, userId);
      expect(wp.isDefault).toBe(true);

      const { data: persistedSettings } = await admin
        .from("win_plan_settings")
        .select("org_id")
        .eq("org_id", orgAId)
        .maybeSingle();
      expect(persistedSettings).toBeNull();

      // 2. Check-in bridge converts shift start timestamp to orgs.timezone date
      const expectedLocalDate = todayInTimeZone(
        "America/New_York",
        new Date(shiftStartIso),
      );
      expect(expectedLocalDate).toBe("2026-12-19");

      const purePrefill = resolveFieldLogPrefill({
        orgTimezone: "America/New_York",
        todayDate: "2026-12-22",
        rawShiftId: shiftAId,
        rawVolunteers: "7",
        orgEvents: [{ id: evAId, title: "Bridge Canvass A", status: "published" }],
        orgShifts: [
          {
            id: shiftAId,
            event_id: evAId,
            starts_at: shiftStartIso,
            ends_at: shiftEndIso,
            status: "active",
          },
        ],
      });
      expect(purePrefill.eventId).toBe(evAId);
      expect(purePrefill.shiftId).toBe(shiftAId);
      expect(purePrefill.activityDate).toBe("2026-12-19");
      expect(purePrefill.dateDerivedFromShift).toBe(true);
      expect(purePrefill.volunteersAttended).toBe(7);

      // 3. Cross-org eventId/shiftId, future dates, and negative volunteers are ignored safely.
      const sanitized = await loadFieldLogBridgeData({
        orgId: orgAId,
        orgTimezone: "America/New_York",
        todayDate: "2026-12-22",
        rawEventId: evBId,
        rawShiftId: shiftBId,
        rawDate: "2099-01-01",
        rawVolunteers: "-5",
      });
      expect(sanitized.prefill.eventId).toBeNull();
      expect(sanitized.prefill.shiftId).toBeNull();
      expect(sanitized.prefill.activityDate).toBe("2026-12-22");
      expect(sanitized.prefill.volunteersAttended).toBeNull();
      expect(sanitized.prefill.ignoredParams).toEqual([
        "eventId",
        "shiftId",
        "date",
        "volunteers",
      ]);
      expect(sanitized.existingShiftEntryCount).toBe(0);

      // 4. Existing field_log entry for shiftAId triggers non-blocking warning count.
      await admin.from("field_log").insert({
        org_id: orgAId,
        logged_by: userId,
        event_id: evAId,
        shift_id: shiftAId,
        activity_date: "2026-12-19",
        activity_type: "canvass",
        volunteers_attended: 3,
        attempts: 60,
        contacts: 15,
        support_ids: 6,
        notes: "Morning packet",
        idempotency_key: `a4-key-${suffix}`,
      });

      const withWarning = await loadFieldLogBridgeData({
        orgId: orgAId,
        orgTimezone: "America/New_York",
        todayDate: "2026-12-22",
        rawEventId: evAId,
        rawShiftId: shiftAId,
        rawDate: "2026-12-19",
        rawVolunteers: "3",
      });
      expect(withWarning.prefill.eventId).toBe(evAId);
      expect(withWarning.prefill.shiftId).toBe(shiftAId);
      expect(withWarning.existingShiftEntryCount).toBe(1);
      expect(withWarning.existingShiftLatestDate).toBe("2026-12-19");
    } finally {
      await admin.from("orgs").delete().in("id", [orgAId, orgBId]);
      await admin.auth.admin.deleteUser(userId);
    }
  });
});
