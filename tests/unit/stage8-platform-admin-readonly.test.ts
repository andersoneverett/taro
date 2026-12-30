import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Stage 8 — Platform-admin read-only model, nav consistency, and Operator Console naming", () => {
  it("renders universal read-only Platform Admin banner and comprehensive suspended-workspace banner in org layout", () => {
    const layout = readFile("src/app/app/[orgSlug]/layout.tsx");
    expect(layout).toContain("Viewing in read-only Platform Admin mode.");
    expect(layout).toContain('displayRole === "platform_admin"');
    expect(layout).toContain("This workspace is currently suspended and read-only.");
    expect(layout).toContain("Win Plan");
    expect(layout).toContain("calling");
    expect(layout).toContain("email settings and templates");
  });

  it("allows Platform Admins to view Events, Event detail, Settings, and Team read-only without redirecting", () => {
    for (const rel of [
      "src/app/app/[orgSlug]/events/page.tsx",
      "src/app/app/[orgSlug]/events/[eventId]/page.tsx",
      "src/app/app/[orgSlug]/settings/page.tsx",
      "src/app/app/[orgSlug]/members/page.tsx",
    ]) {
      const src = readFile(rel);
      expect(src, `${rel} must allow isPlatformAdmin`).toContain(
        "!membership && !auth.isPlatformAdmin",
      );
      expect(src, `${rel} must pass isReadOnlyPlatformAdmin`).toContain(
        "isReadOnlyPlatformAdmin",
      );
    }
  });

  it("blocks Platform Admin edits on Win Plan and Email Settings/Templates in both pages and API routes", () => {
    const winPlanPage = readFile("src/app/app/[orgSlug]/win-plan/page.tsx");
    expect(winPlanPage).toContain(
      'const canEdit = effectiveRole === "admin" && org.status === "active";',
    );

    const emailPage = readFile(
      "src/app/app/[orgSlug]/settings/emails/page.tsx",
    );
    expect(emailPage).toContain(
      'const canEdit = effectiveRole === "admin" && org.status === "active";',
    );

    const winPlanApi = readFile("src/app/api/orgs/[orgSlug]/win-plan/route.ts");
    const putWinPlanBlock = winPlanApi.slice(winPlanApi.indexOf("export async function PUT"));
    expect(putWinPlanBlock).toContain("requireOrgRole(request,");
    expect(putWinPlanBlock).not.toContain("requireOrgRoleOrPlatformAdmin");

    const emailSettingsApi = readFile(
      "src/app/api/orgs/[orgSlug]/email-settings/route.ts",
    );
    const putEmailSettingsBlock = emailSettingsApi.slice(
      emailSettingsApi.indexOf("export async function PUT"),
    );
    expect(putEmailSettingsBlock).toContain("requireOrgRole(request,");
    expect(putEmailSettingsBlock).not.toContain("requireOrgRoleOrPlatformAdmin");

    const emailTplApi = readFile(
      "src/app/api/orgs/[orgSlug]/email-templates/[templateKey]/route.ts",
    );
    expect(emailTplApi).toContain("requireOrgRole(request,");
    expect(emailTplApi).not.toContain("requireOrgRoleOrPlatformAdmin");
  });

  it("provides consistent Emails and Events navigation across roles, keeps zero /admin links in organizer shell, and unifies Operator Console naming", () => {
    const nav = readFile("src/components/org-shell-nav.tsx");
    expect(nav).toContain('label: "Emails"');
    expect(nav).toContain('label: "Events"');
    expect(nav).not.toContain("/admin");
    expect(nav).not.toContain("Operator Console");
    expect(nav).not.toContain(">Platform Admin<");

    const adminPage = readFile("src/app/admin/page.tsx");
    expect(adminPage).toContain("Operator Console");
    expect(adminPage).not.toContain("Platform Operator Console");

    const adminConsole = readFile("src/components/admin-console.tsx");
    expect(adminConsole).toContain("Operator Console");
    expect(adminConsole).not.toContain("Platform Operator Console");

    const overview = readFile("src/app/app/[orgSlug]/page.tsx");
    expect(overview).toContain("/settings/emails");
    expect(overview).not.toContain("/app/${org.slug}/emails`");
  });
});
