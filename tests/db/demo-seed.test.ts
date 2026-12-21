import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createAdminClient, getLocalSupabaseEnv } from "./helpers";

describe("npm run db:reset:demo", () => {
  it("seeds 1 demo org, 1 admin, 3 published events, @example.com people, RSVPs, and manage tokens without logging PII", () => {
    const localEnv = getLocalSupabaseEnv();
    const output = execFileSync("npm", ["run", "db:reset:demo"], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "development",
        NEXT_PUBLIC_SUPABASE_URL: localEnv.apiUrl,
        SUPABASE_SERVICE_ROLE_KEY: localEnv.serviceRoleKey,
        TOKEN_SECRETS_JSON:
          process.env.TOKEN_SECRETS_JSON ??
          '{"1":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}',
        TOKEN_SECRET_CURRENT_VERSION:
          process.env.TOKEN_SECRET_CURRENT_VERSION ?? "1",
      },
    });

    // Zero raw emails/phones should appear in stdout.
    expect(output).not.toContain("@example.com");
    expect(output).not.toContain("+1202555");
  }, 120_000);

  it("populates expected demo rows in Postgres", async () => {
    const admin = createAdminClient();

    const { data: orgs } = await admin.from("orgs").select("id, is_demo, status");
    expect(orgs?.filter((o) => o.is_demo && o.status === "active").length).toBe(1);
    const demoOrgId = orgs!.find((o) => o.is_demo)!.id;

    const { data: events } = await admin
      .from("events")
      .select("id, status, visibility")
      .eq("org_id", demoOrgId);
    expect(events?.length).toBe(3);
    expect(events?.every((e) => e.status === "published")).toBe(true);

    const { data: people } = await admin
      .from("people")
      .select("id, email, unsubscribe_token_hash, unsubscribe_key_version")
      .eq("org_id", demoOrgId);
    expect((people?.length ?? 0) >= 4).toBe(true);
    for (const p of people ?? []) {
      expect(p.email.endsWith("@example.com")).toBe(true);
      expect(p.unsubscribe_token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(p.unsubscribe_key_version).toBeGreaterThanOrEqual(1);
    }

    const { data: rsvps } = await admin
      .from("rsvps")
      .select("status")
      .eq("org_id", demoOrgId);
    const statuses = new Set((rsvps ?? []).map((r) => r.status));
    expect(statuses.has("confirmed")).toBe(true);
    expect(statuses.has("attended")).toBe(true);
    expect(statuses.has("no_show")).toBe(true);

    const { data: manageTokens } = await admin
      .from("event_manage_tokens")
      .select("token_hash, key_version")
      .eq("org_id", demoOrgId);
    expect((manageTokens?.length ?? 0) >= 1).toBe(true);
    for (const tok of manageTokens ?? []) {
      expect(tok.token_hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
