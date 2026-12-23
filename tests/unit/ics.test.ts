import { describe, expect, it } from "vitest";
import {
  buildOutboxIcsAttachments,
  buildShiftIcs,
  escapeIcsText,
  foldIcsLine,
  formatIcsUtc,
} from "@/lib/email/ics";

describe("RFC 5545 .ics builder", () => {
  const shiftId = "11111111-1111-4111-8111-111111111111";
  const cancelledShiftId = "22222222-2222-4222-8222-222222222222";
  const appBaseUrl = "https://events.allpolitics.example";

  it("formats UTC timestamps and escapes RFC 5545 text", () => {
    expect(formatIcsUtc("2027-03-14T15:30:45.000Z")).toBe("20270314T153045Z");
    expect(escapeIcsText("Line 1; with, comma\\slash\nLine 2\r\nLine 3")).toBe(
      "Line 1\\; with\\, comma\\\\slash\\nLine 2\\nLine 3",
    );
  });

  it("folds lines strictly at 75 UTF-8 octets without splitting multi-byte characters", () => {
    const line = `SUMMARY:${"é".repeat(60)} — Community Canvass`;
    const folded = foldIcsLine(line);
    const parts = folded.split("\r\n");

    expect(parts.length).toBeGreaterThan(1);
    for (let i = 0; i < parts.length; i += 1) {
      expect(Buffer.byteLength(parts[i]!, "utf8")).toBeLessThanOrEqual(75);
      if (i > 0) {
        expect(parts[i]!.startsWith(" ")).toBe(true);
      }
    }
    // Reconstructing unfolded content preserves every character losslessly.
    const unfolded = parts.map((p, idx) => (idx === 0 ? p : p.slice(1))).join("");
    expect(unfolded).toBe(line);
  });

  it("keeps deterministic UID across sequence increments and REQUEST/CANCEL methods", () => {
    const base = {
      appBaseUrl,
      summary: "Weekend Canvass",
      description: "Meet at HQ",
      location: "123 Main St",
      manageUrl: `${appBaseUrl}/m/tok123`,
      dtstamp: "2027-01-01T00:00:00Z",
    };

    const req0 = buildShiftIcs({
      ...base,
      method: "REQUEST",
      shift: {
        shift_id: shiftId,
        sequence: 0,
        starts_at: "2027-05-01T14:00:00Z",
        ends_at: "2027-05-01T17:00:00Z",
      },
    });
    const req1 = buildShiftIcs({
      ...base,
      method: "REQUEST",
      shift: {
        shift_id: shiftId,
        sequence: 1,
        starts_at: "2027-05-01T15:00:00Z",
        ends_at: "2027-05-01T18:00:00Z",
      },
    });
    const cancel2 = buildShiftIcs({
      ...base,
      method: "CANCEL",
      shift: {
        shift_id: shiftId,
        sequence: 2,
        starts_at: "2027-05-01T15:00:00Z",
        ends_at: "2027-05-01T18:00:00Z",
      },
    });

    const uidLine = `UID:${shiftId}@events.allpolitics.example`;
    expect(req0).toContain("PRODID:-//Taro//Volunteer Events//EN\r\n");
    expect(req0).toContain(uidLine);
    expect(req1).toContain(uidLine);
    expect(cancel2).toContain(uidLine);

    expect(req0).toContain("METHOD:REQUEST\r\n");
    expect(req0).toContain("SEQUENCE:0\r\n");
    expect(req0).toContain("STATUS:CONFIRMED\r\n");

    expect(req1).toContain("SEQUENCE:1\r\n");
    expect(req1).toContain("DTSTART:20270501T150000Z\r\n");

    expect(cancel2).toContain("METHOD:CANCEL\r\n");
    expect(cancel2).toContain("SEQUENCE:2\r\n");
    expect(cancel2).toContain("STATUS:CANCELLED\r\n");
  });

  it("emits both REQUEST and CANCEL attachments for rsvp_changed", () => {
    const attachments = buildOutboxIcsAttachments({
      kind: "rsvp_changed",
      icsMethod: "REQUEST",
      appBaseUrl,
      eventTitle: "Phonebank",
      orgName: "Metro Civic",
      location: "Virtual",
      joinUrl: "https://meet.example.com/room",
      shifts: [
        {
          shift_id: shiftId,
          sequence: 0,
          starts_at: "2027-06-01T18:00:00Z",
          ends_at: "2027-06-01T20:00:00Z",
        },
      ],
      cancelledShifts: [
        {
          shift_id: cancelledShiftId,
          sequence: 1,
          starts_at: "2027-06-02T18:00:00Z",
          ends_at: "2027-06-02T20:00:00Z",
        },
      ],
    });

    expect(attachments).toHaveLength(2);

    const activeText = Buffer.from(attachments[0]!.content, "base64").toString("utf8");
    expect(activeText).toContain("METHOD:REQUEST\r\n");
    expect(activeText).toContain(`UID:${shiftId}@events.allpolitics.example`);
    expect(activeText).toContain("STATUS:CONFIRMED\r\n");

    const cancelText = Buffer.from(attachments[1]!.content, "base64").toString("utf8");
    expect(cancelText).toContain("METHOD:CANCEL\r\n");
    expect(cancelText).toContain(`UID:${cancelledShiftId}@events.allpolitics.example`);
    expect(cancelText).toContain("SEQUENCE:1\r\n");
    expect(cancelText).toContain("STATUS:CANCELLED\r\n");
  });
});
