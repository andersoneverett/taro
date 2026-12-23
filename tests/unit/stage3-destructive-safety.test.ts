import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readComponent(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 3 — Destructive-action safety", () => {
  it("event detail page and editor default to Roster/Check-In tab and keep Cancel Event in a Danger Zone", () => {
    const pageSrc = readComponent("src/app/app/[orgSlug]/events/[eventId]/page.tsx");
    const editorSrc = readComponent("src/components/event-detail-editor.tsx");

    expect(pageSrc).toContain('resolvedSearchParams?.tab === "edit" ? "edit" : "checkin"');
    expect(editorSrc).toContain('initialTab = "checkin"');
    expect(editorSrc).toContain("Danger Zone");
    expect(editorSrc).toContain("Cancel event — emails");
    expect(editorSrc).toContain("days later");
    expect(editorSrc).toContain("InlineConfirmButton");
  });

  it("team screen guards sole admin removal and requires confirmation on role change and removal", () => {
    const membersSrc = readComponent("src/components/org-members-manager.tsx");

    expect(membersSrc).toContain("isSoleAdmin");
    expect(membersSrc).toContain("Cannot remove the sole workspace admin");
    expect(membersSrc).toContain("pendingRoles");
    expect(membersSrc).toContain("InlineConfirmButton");
    expect(membersSrc).toContain("Invite pending");
    expect(membersSrc).toContain("Last active");
  });

  it("every Stage 3.2 destructive surface uses InlineConfirmButton with consequence copy", () => {
    const checks: Array<[string, string]> = [
      ["src/components/events-manager.tsx", "Cancel event — emails confirmed volunteers"],
      ["src/components/admin-console.tsx", "Suspend org — disables edits and public RSVPs"],
      ["src/components/admin-console.tsx", "Reset MFA — removes their authenticator"],
      ["src/components/org-email-settings-client.tsx", "Reset template — your custom copy is deleted"],
      ["src/components/shift-debriefs-panel.tsx", "Delete debrief — removes this record"],
      ["src/components/org-people-manager.tsx", 'label="Delete Tag"'],
      ["src/components/org-people-manager.tsx", 'label="Delete Segment"'],
      ["src/components/supporter-profile-client.tsx", "Rotate link — previously shared links stop working"],
      ["src/components/supporter-profile-client.tsx", "Revoke link — previously shared links stop working"],
      ["src/components/supporter-profile-client.tsx", 'label="Remove ID"'],
      ["src/components/supporter-profile-client.tsx", 'label="Delete Activity"'],
      ["src/components/field-log-client.tsx", 'label="Delete Entry"'],
    ];

    for (const [file, expected] of checks) {
      const src = readComponent(file);
      expect(src, `${file} should import InlineConfirmButton`).toContain("InlineConfirmButton");
      expect(src, `${file} should contain ${expected}`).toContain(expected);
    }

    // No native browser window.confirm in field-log-client
    expect(readComponent("src/components/field-log-client.tsx")).not.toContain("window.confirm");
  });
});
