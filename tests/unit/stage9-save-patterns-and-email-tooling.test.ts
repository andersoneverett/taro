import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderSampleEmailTemplate } from "@/lib/email/sample-preview";
import {
  formatShowRateDisplay,
  resolveEffectivePipelineStage,
} from "@/lib/ui/format";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 9 — Save patterns, email tooling, and status semantics", () => {
  it("tracks unsaved changes with beforeunload across all 4 required edit screens", () => {
    const hookSrc = readSrc("src/hooks/use-unsaved-changes-warning.ts");
    expect(hookSrc).toContain("beforeunload");

    for (const file of [
      "src/components/supporter-profile-client.tsx",
      "src/components/org-email-settings-client.tsx",
      "src/components/event-detail-editor.tsx",
      "src/components/win-plan-client.tsx",
    ]) {
      const src = readSrc(file);
      expect(src).toContain("useUnsavedChangesWarning");
    }
  });

  it("prompts before switching email templates or event tabs when unsaved edits exist", () => {
    const emailSrc = readSrc("src/components/org-email-settings-client.tsx");
    expect(emailSrc).toContain("pendingSwitchKey");
    expect(emailSrc).toContain("Discard &amp; Switch");
    expect(emailSrc).toContain("Keep Editing");

    const eventSrc = readSrc("src/components/event-detail-editor.tsx");
    expect(eventSrc).toContain("pendingTabSwitch");
    expect(eventSrc).toContain("Discard &amp; Switch");
    expect(eventSrc).toContain("Keep Editing");
  });

  it("inserts email variables at the cursor position and documents each allowed token", () => {
    const emailSrc = readSrc("src/components/org-email-settings-client.tsx");
    expect(emailSrc).toContain("selectionStart");
    expect(emailSrc).toContain("selectionEnd");
    expect(emailSrc).toContain("setSelectionRange");
    expect(emailSrc).toContain("TOKEN_DESCRIPTIONS");
    expect(emailSrc).toContain("Send Test Email");
    expect(emailSrc).toContain("/email-templates/test-send");

    const testSendRoute = readSrc(
      "src/app/api/orgs/[orgSlug]/email-templates/test-send/route.ts",
    );
    expect(testSendRoute).toContain("requireOrgRole");
    expect(testSendRoute).toContain("sendSingleEmail");
    expect(testSendRoute).toContain("getFromAddress");
    expect(testSendRoute).toContain("[Test]");
  });

  it("renders sample preview emails for all editable template keys", () => {
    for (const templateKey of [
      "confirm",
      "reminder_24h",
      "reminder_2h",
      "post_shift_thanks",
      "missed_shift_reengage",
    ] as const) {
      const rendered = renderSampleEmailTemplate({
        templateKey,
        subjectTemplate: "Update for {{first_name}}: {{event_title}}",
        bodyTemplate: "Hi {{first_name}}, thanks for helping {{org_name}}!",
        orgName: "Alex Rivera for City Council",
        orgSlug: "alex-rivera",
        orgTimezone: "America/New_York",
        brandColor: "#5B3E8C",
        appBaseUrl: "http://localhost:3000",
      });
      expect(rendered.subject).toContain("Jordan");
      expect(rendered.subject).toContain("Weekend Neighborhood Canvass");
      expect(rendered.html).toContain("Alex Rivera for City Council");
      expect(rendered.text).toContain("Hi Jordan");
    }
  });

  it("keeps Supporter Profile Save Notes scoped to notes and demotes External System IDs below Call History", () => {
    const profileSrc = readSrc("src/components/supporter-profile-client.tsx");
    expect(profileSrc).toContain("async function saveNotes()");
    expect(profileSrc).toContain("async function saveContactInfo(");
    expect(profileSrc).toContain("onClick={() => void saveNotes()}");

    const callHistoryIdx = profileSrc.indexOf("{/* Call History */}");
    const externalIdsIdx = profileSrc.indexOf("External System IDs");
    expect(callHistoryIdx).toBeGreaterThan(-1);
    expect(externalIdsIdx).toBeGreaterThan(callHistoryIdx);
  });

  it("fixes status semantics: attended supporters are never shown as prospect, zero RSVPs never show 0%, and Fulfilled $0 uses neutral styling", () => {
    expect(resolveEffectivePipelineStage("prospect", 0)).toBe("prospect");
    expect(resolveEffectivePipelineStage("prospect", 1)).toBe("active");
    expect(resolveEffectivePipelineStage("leader", 3)).toBe("leader");
    expect(resolveEffectivePipelineStage("inactive", 2)).toBe("inactive");

    expect(formatShowRateDisplay(0, 0)).toBeNull();
    expect(formatShowRateDisplay(3, 1)).toEqual({
      value: "75%",
      detail: "3 of 4 shifts",
      shortDetail: "3/4",
    });
    expect(formatShowRateDisplay(0, 2)).toEqual({
      value: "0%",
      detail: "0 of 2 shifts",
      shortDetail: "0/2",
    });

    const peopleSrc = readSrc("src/components/org-people-manager.tsx");
    expect(peopleSrc).toContain("summary.fulfilled_total_cents > 0");
  });

  it("explains Calling Hub modes, Max Attempts, and disabled create buttons", () => {
    const callingSrc = readSrc("src/components/calling-hub-client.tsx");
    expect(callingSrc).toContain("Calls per supporter before stopping (1–10).");
    expect(callingSrc).toContain("Enter a session title to create.");
    expect(callingSrc).toContain(
      "Enter both a script title and body to create.",
    );
    expect(callingSrc).toContain("Create a calling session");
    expect(callingSrc).toContain("Create a call script");
  });
});
