import { describe, expect, it, vi } from "vitest";
import {
  buildFollowUpTextTemplate,
  buildSmsHref,
  clearCallDraft,
  detectUnresolvedPlaceholders,
  preventEnterSubmitOnSelect,
  readCallDraft,
  renderScriptTemplate,
  resolveCallerDisplayName,
  sanitizeSmsPhone,
  writeCallDraft,
} from "@/lib/calling/script-utils";

describe("Batch C3c-4: C1 select Enter guard, script utils, SMS safety & draft persistence", () => {
  it("prevents accidental Enter submission strictly on <select> controls and ignores IME composition", () => {
    const selectPrevent = vi.fn();
    preventEnterSubmitOnSelect({
      key: "Enter",
      currentTarget: { tagName: "SELECT" },
      target: { tagName: "SELECT" } as unknown as EventTarget,
      preventDefault: selectPrevent,
    });
    expect(selectPrevent).toHaveBeenCalledTimes(1);

    const imePrevent = vi.fn();
    preventEnterSubmitOnSelect({
      key: "Enter",
      currentTarget: { tagName: "SELECT" },
      target: { tagName: "SELECT" } as unknown as EventTarget,
      nativeEvent: { isComposing: true },
      preventDefault: imePrevent,
    });
    expect(imePrevent).not.toHaveBeenCalled();

    const inputPrevent = vi.fn();
    preventEnterSubmitOnSelect({
      key: "Enter",
      currentTarget: { tagName: "INPUT" },
      target: { tagName: "INPUT" } as unknown as EventTarget,
      preventDefault: inputPrevent,
    });
    expect(inputPrevent).not.toHaveBeenCalled();

    const buttonPrevent = vi.fn();
    preventEnterSubmitOnSelect({
      key: "Enter",
      currentTarget: { tagName: "BUTTON" },
      target: { tagName: "BUTTON" } as unknown as EventTarget,
      preventDefault: buttonPrevent,
    });
    expect(buttonPrevent).not.toHaveBeenCalled();
  });

  it("renders script merge variables with safe fallbacks and rejects non-https donate_url", () => {
    const rendered = renderScriptTemplate(
      "Hi {{first_name}} from {{org_name}}! Link: {{donate_url}} Unknown: {{mystery}}",
      {
        first_name: "Maya",
        org_name: "Maple Valley Neighbors",
        donate_url: "javascript:alert(1)",
      },
    );
    expect(rendered).toBe(
      "Hi Maya from Maple Valley Neighbors! Link:  Unknown: {{mystery}}",
    );

    const safe = renderScriptTemplate("Donate at {{donate_url}}", {
      donate_url: "https://secure.example.org/donate",
    });
    expect(safe).toBe("Donate at https://secure.example.org/donate");
  });

  it("detects unresolved {{variable}} and [Placeholder] tokens while ignoring Markdown links", () => {
    const found = detectUnresolvedPlaceholders(
      "Hi {{first_name}}, join us on [Insert Date] or visit [our site](https://example.org).",
    );
    expect(found).toEqual(["{{first_name}}", "[Insert Date]"]);
    expect(detectUnresolvedPlaceholders("Clean copy with [link](https://example.org).")).toEqual([]);
  });

  it("sanitizes SMS phone numbers (+ and digits only) and encodes message body", () => {
    expect(sanitizeSmsPhone("+1 (202) 555-0199")).toBe("+12025550199");
    expect(sanitizeSmsPhone("202-555-0199;ext=4")).toBe("20255501994");
    expect(sanitizeSmsPhone("no-digits")).toBeNull();
    expect(sanitizeSmsPhone(null)).toBeNull();

    const href = buildSmsHref("+1 (202) 555-0199", "Hi Maya & Alex!");
    expect(href).toBe("sms:+12025550199?&body=Hi%20Maya%20%26%20Alex!");
    expect(buildSmsHref(null, "Hello")).toBeNull();

    const txt = buildFollowUpTextTemplate({
      mode: "volunteer_recruitment",
      firstName: "Maya",
      orgName: "Maple Valley",
      eventTitle: "Saturday Canvass",
      disposition: "left_voicemail",
    });
    expect(txt).toContain("Saturday Canvass");
  });

  it("round-trips and clears sessionStorage mid-call drafts", () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };

    writeCallDraft("sess-1", "item-1", {
      disposition: "callback",
      notes: "Call back after 6pm",
      callbackAt: "2026-12-30T18:00",
      selectedShiftId: "",
      pledgeDollars: "",
    }, fakeStorage);

    expect(readCallDraft("sess-1", "item-1", fakeStorage)).toEqual({
      disposition: "callback",
      notes: "Call back after 6pm",
      callbackAt: "2026-12-30T18:00",
      selectedShiftId: "",
      pledgeDollars: "",
    });

    clearCallDraft("sess-1", "item-1", fakeStorage);
    expect(readCallDraft("sess-1", "item-1", fakeStorage)).toBeNull();
  });

  it("resolves human caller display names without leaking generic prefixes like admin", () => {
    expect(
      resolveCallerDisplayName({
        userMetadata: { full_name: "Jordan Rivera" },
        email: "admin@campaign.org",
      }),
    ).toBe("Jordan Rivera");
    expect(
      resolveCallerDisplayName({
        userMetadata: {},
        email: "admin@campaign.org",
      }),
    ).toBe("a campaign volunteer");
    expect(
      resolveCallerDisplayName({
        userMetadata: {},
        email: "maya.chen@campaign.org",
      }),
    ).toBe("Maya Chen");
    expect(
      resolveCallerDisplayName({
        userMetadata: {},
        email: "info@campaign.org",
      }),
    ).toBe("a campaign volunteer");
  });

  it("uses neutral follow-up text when no disposition has been selected yet", () => {
    const txt = buildFollowUpTextTemplate({
      mode: "volunteer_recruitment",
      firstName: "Maya",
      orgName: "Maple Valley",
      eventTitle: "Saturday Canvass",
      disposition: null,
    });
    expect(txt).not.toContain("great connecting");
    expect(txt).toContain("Saturday Canvass");
  });
});
