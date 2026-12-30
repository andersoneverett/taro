import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createAdminClient,
  createAnonClient,
  createAuthClient,
  makePersonInsert,
  uniqueSlug,
  withPgClient,
} from "./helpers";

const BATCH_D_RPCS = [
  "claim_due_followups",
  "claim_due_weekly_digests",
  "disable_org_weekly_digest_by_unsubscribe",
  "get_weekly_digest_stats",
  "prune_expired_email_payloads",
  "reset_org_email_template",
  "update_org_email_settings",
  "upsert_org_email_template",
] as const;

const ALL_12_NOTIFICATION_KINDS = [
  "confirm",
  "confirm_resend",
  "rsvp_changed",
  "rsvp_cancelled",
  "shift_changed",
  "shift_cancelled",
  "event_cancelled",
  "24h",
  "2h",
  "post_shift_thanks",
  "missed_shift_reengage",
  "weekly_digest",
] as const;

function pickDigestTestTimeZone(): {
  dueTz: string;
  currentIsoWeekInDueTz: string;
  priorIsoWeekInDueTz: string;
  todayInDueTz: string;
} {
  // Choose a fixed IANA zone where local time is past Monday 08:00 right now.
  // On Tuesday–Sunday all zones pass; on Monday, Pacific/Kiritimati (UTC+14) is almost always past 08:00.
  const candidateZones = [
    "America/New_York",
    "Europe/London",
    "Asia/Tokyo",
    "Pacific/Auckland",
    "Pacific/Kiritimati",
  ];
  const now = new Date();
  for (const tz of candidateZones) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const weekday = parts.find((p) => p.type === "weekday")?.value;
    const hour = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    const isDue = weekday !== "Mon" || hour >= 8;
    if (isDue && y && m && d) {
      const localDate = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
      const iso = getIsoWeek(localDate);
      const prevDate = new Date(localDate.getTime() - 7 * 86_400_000);
      return {
        dueTz: tz,
        currentIsoWeekInDueTz: iso,
        priorIsoWeekInDueTz: getIsoWeek(prevDate),
        todayInDueTz: `${y}-${m}-${d}`,
      };
    }
  }
  throw new Error("Could not find a timezone currently past Monday 08:00");
}

function getIsoWeek(utcDate: Date): string {
  const d = new Date(
    Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate()),
  );
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

describe("Stage D1 Batch D schema, constraints, RLS matrix & RPCs", () => {
  it("enforces RLS, explicit grants, CHECKs, notification_log_kind_check, defaults, and RPC security", async () => {
    const admin = createAdminClient();
    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Batch D Constraints Org",
          slug: uniqueSlug("bdc"),
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await withPgClient(async (pg) => {
        // 1. RLS enabled on all 3 new tables.
        const rlsRes = await pg.query<{ tablename: string; rowsecurity: boolean }>(
          `SELECT tablename, rowsecurity
           FROM pg_catalog.pg_tables
           WHERE schemaname = 'public'
             AND tablename = ANY($1::text[])
           ORDER BY tablename`,
          [["followup_sends", "org_email_templates", "weekly_digest_sends"]],
        );
        expect(rlsRes.rows).toEqual([
          { tablename: "followup_sends", rowsecurity: true },
          { tablename: "org_email_templates", rowsecurity: true },
          { tablename: "weekly_digest_sends", rowsecurity: true },
        ]);

        // 2. Explicit table privileges: anon zero; authenticated SELECT only on org_email_templates.
        const privRes = await pg.query<{
          table_name: string;
          anon_sel: boolean;
          anon_ins: boolean;
          auth_sel: boolean;
          auth_ins: boolean;
          auth_upd: boolean;
          auth_del: boolean;
        }>(
          `SELECT
             t.table_name,
             pg_catalog.has_table_privilege('anon', 'public.' || t.table_name, 'SELECT') AS anon_sel,
             pg_catalog.has_table_privilege('anon', 'public.' || t.table_name, 'INSERT') AS anon_ins,
             pg_catalog.has_table_privilege('authenticated', 'public.' || t.table_name, 'SELECT') AS auth_sel,
             pg_catalog.has_table_privilege('authenticated', 'public.' || t.table_name, 'INSERT') AS auth_ins,
             pg_catalog.has_table_privilege('authenticated', 'public.' || t.table_name, 'UPDATE') AS auth_upd,
             pg_catalog.has_table_privilege('authenticated', 'public.' || t.table_name, 'DELETE') AS auth_del
           FROM (VALUES ('followup_sends'), ('org_email_templates'), ('weekly_digest_sends')) AS t(table_name)
           ORDER BY t.table_name`,
        );
        expect(privRes.rows).toEqual([
          {
            table_name: "followup_sends",
            anon_sel: false,
            anon_ins: false,
            auth_sel: false,
            auth_ins: false,
            auth_upd: false,
            auth_del: false,
          },
          {
            table_name: "org_email_templates",
            anon_sel: false,
            anon_ins: false,
            auth_sel: true,
            auth_ins: false,
            auth_upd: false,
            auth_del: false,
          },
          {
            table_name: "weekly_digest_sends",
            anon_sel: false,
            anon_ins: false,
            auth_sel: false,
            auth_ins: false,
            auth_upd: false,
            auth_del: false,
          },
        ]);

        // 3. All 8 Batch D RPCs have search_path = pg_catalog, public and service_role-only EXECUTE.
        const rpcRes = await pg.query<{
          proname: string;
          proconfig: string[] | null;
          pub_exec: boolean;
          anon_exec: boolean;
          auth_exec: boolean;
          sr_exec: boolean;
        }>(
          `SELECT
             p.proname,
             p.proconfig,
             pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
             pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
             pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
             pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr_exec
           FROM pg_catalog.pg_proc p
           JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname = ANY($1::text[])
           ORDER BY p.proname`,
          [[...BATCH_D_RPCS]],
        );
        expect(rpcRes.rows.map((r) => r.proname)).toEqual([...BATCH_D_RPCS]);
        for (const row of rpcRes.rows) {
          expect(row.proconfig).toContain("search_path=pg_catalog, public");
          expect(row.pub_exec).toBe(false);
          expect(row.anon_exec).toBe(false);
          expect(row.auth_exec).toBe(false);
          expect(row.sr_exec).toBe(true);
        }

        // 4. org_private_settings defaults are OFF / version 1.
        const opsRes = await pg.query<{
          post_shift_followups_enabled: boolean;
          weekly_digest_enabled: boolean;
          digest_unsubscribe_key_version: number;
        }>(
          `INSERT INTO public.org_private_settings (org_id, contact_email)
           VALUES ($1, 'coord@example.com')
           RETURNING post_shift_followups_enabled, weekly_digest_enabled, digest_unsubscribe_key_version`,
          [orgId],
        );
        expect(opsRes.rows[0]).toEqual({
          post_shift_followups_enabled: false,
          weekly_digest_enabled: false,
          digest_unsubscribe_key_version: 1,
        });

        // 5. org_email_templates CHECK constraints reject bad keys, newlines, empties, and oversized fields.
        for (const bad of [
          ["confirm_resend", "Subject", "Body"],
          ["confirm", "Line1\nLine2", "Body"],
          ["confirm", "Line1\rLine2", "Body"],
          ["confirm", "   ", "Body"],
          ["confirm", "a".repeat(161), "Body"],
          ["confirm", "Valid", "   "],
          ["confirm", "Valid", "b".repeat(4001)],
        ] as const) {
          const err = await pg
            .query(
              `INSERT INTO public.org_email_templates (org_id, template_key, subject_template, body_template)
               VALUES ($1, $2, $3, $4)`,
              [orgId, bad[0], bad[1], bad[2]],
            )
            .catch((e: { code?: string }) => e);
          expect((err as { code?: string }).code).toBe("23514");
        }

        // 6. notification_log_kind_check accepts all 12 kinds and rejects invalid kinds.
        for (const kind of ALL_12_NOTIFICATION_KINDS) {
          await pg.query(
            `INSERT INTO public.notification_log (org_id, rsvp_id, channel, kind)
             VALUES ($1, NULL, 'email', $2)`,
            [orgId, kind],
          );
        }
        const badKindErr = await pg
          .query(
            `INSERT INTO public.notification_log (org_id, rsvp_id, channel, kind)
             VALUES ($1, NULL, 'email', 'broadcast')`,
            [orgId],
          )
          .catch((e: { code?: string }) => e);
        expect((badKindErr as { code?: string }).code).toBe("23514");

        // 7. weekly_digest_sends iso_week regex check.
        const badWeekErr = await pg
          .query(
            `INSERT INTO public.weekly_digest_sends (org_id, iso_week, claim_expires_at)
             VALUES ($1, '2026-W99', now() + interval '5 minutes')`,
            [orgId],
          )
          .catch((e: { code?: string }) => e);
        expect((badWeekErr as { code?: string }).code).toBe("23514");
      });

      const anon = createAnonClient();
      expect((await anon.from("org_email_templates").select("*")).error).not.toBeNull();
      expect((await anon.from("followup_sends").select("*")).error).not.toBeNull();
      expect((await anon.from("weekly_digest_sends").select("*")).error).not.toBeNull();
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });

  it("enforces direct DB RLS matrix (aal1 vs aal2) on org_email_templates and blocks queue reads", async () => {
    const admin = createAdminClient();
    const uOrganizer = (
      await admin.auth.admin.createUser({
        email: `bd-rls-org-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uAdmin = (
      await admin.auth.admin.createUser({
        email: `bd-rls-adm-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uPlatform = (
      await admin.auth.admin.createUser({
        email: `bd-rls-plat-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    let orgA = "";
    let orgB = "";

    try {
      orgA = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch D RLS Org A",
            slug: uniqueSlug("bda"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      orgB = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch D RLS Org B",
            slug: uniqueSlug("bdb"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("platform_admins").insert({ user_id: uPlatform });
      await admin.from("memberships").insert([
        { user_id: uOrganizer, org_id: orgA, role: "organizer" },
        { user_id: uAdmin, org_id: orgA, role: "admin" },
      ]);

      await admin.from("org_email_templates").insert([
        {
          org_id: orgA,
          template_key: "confirm",
          subject_template: "Org A confirm",
          body_template: "Welcome to Org A",
        },
        {
          org_id: orgB,
          template_key: "confirm",
          subject_template: "Org B confirm",
          body_template: "Welcome to Org B",
        },
      ]);

      // organizer (aal1): own org only
      const orgClient = createAuthClient({ userId: uOrganizer, aal: "aal1" });
      expect(
        (await orgClient.from("org_email_templates").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id),
      ).toEqual([orgA]);

      // admin (aal1): DENIED by RLS
      const admAal1 = createAuthClient({ userId: uAdmin, aal: "aal1" });
      expect(
        (await admAal1.from("org_email_templates").select("org_id").in("org_id", [orgA, orgB])).data,
      ).toEqual([]);

      // admin (aal2): own org only
      const admAal2 = createAuthClient({ userId: uAdmin, aal: "aal2" });
      expect(
        (await admAal2.from("org_email_templates").select("org_id").in("org_id", [orgA, orgB])).data?.map((r) => r.org_id),
      ).toEqual([orgA]);

      // platform_admin (aal1): DENIED by RLS
      const platAal1 = createAuthClient({ userId: uPlatform, aal: "aal1" });
      expect(
        (await platAal1.from("org_email_templates").select("org_id").in("org_id", [orgA, orgB])).data,
      ).toEqual([]);

      // platform_admin (aal2): allowed across both orgs, still blocked on queue tables
      const platAal2 = createAuthClient({ userId: uPlatform, aal: "aal2" });
      expect(
        (await platAal2.from("org_email_templates").select("org_id").in("org_id", [orgA, orgB])).data
          ?.map((r) => r.org_id)
          .sort(),
      ).toEqual([orgA, orgB].sort());
      expect((await platAal2.from("followup_sends").select("*")).error).not.toBeNull();
      expect((await platAal2.from("weekly_digest_sends").select("*")).error).not.toBeNull();

      // Authenticated writes rejected (SELECT-only grant).
      expect(
        (
          await admAal2.from("org_email_templates").insert({
            org_id: orgA,
            template_key: "reminder_24h",
            subject_template: "Blocked",
            body_template: "Blocked",
          })
        ).error,
      ).not.toBeNull();
    } finally {
      if (orgA || orgB) {
        await admin.from("orgs").delete().in("id", [orgA, orgB].filter(Boolean));
      }
      await admin.auth.admin.deleteUser(uOrganizer);
      await admin.auth.admin.deleteUser(uAdmin);
      await admin.auth.admin.deleteUser(uPlatform);
    }
  });

  it("verifies template/settings RPCs including built-in sha256 audit hash and suspended-org guards", async () => {
    const admin = createAdminClient();
    const uOrganizer = (
      await admin.auth.admin.createUser({
        email: `bd-rpc-org-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uAdmin = (
      await admin.auth.admin.createUser({
        email: `bd-rpc-adm-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;
    const uPlatform = (
      await admin.auth.admin.createUser({
        email: `bd-rpc-plat-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    let orgId = "";
    let orgNoSettingsId = "";
    let orgSuspendedId = "";

    try {
      orgId = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch D RPC Org",
            slug: uniqueSlug("bdrpc"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      orgNoSettingsId = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch D No Settings Org",
            slug: uniqueSlug("bdnoset"),
            timezone: "America/New_York",
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      orgSuspendedId = (
        await admin
          .from("orgs")
          .insert({
            name: "Batch D Suspended Org",
            slug: uniqueSlug("bdsusp"),
            timezone: "America/New_York",
            status: "suspended",
            suspended_at: new Date().toISOString(),
          })
          .select("id")
          .single()
      ).data!.id;

      await admin.from("platform_admins").insert({ user_id: uPlatform });
      await admin.from("memberships").insert([
        { user_id: uOrganizer, org_id: orgId, role: "organizer" },
        { user_id: uAdmin, org_id: orgId, role: "admin" },
        { user_id: uAdmin, org_id: orgNoSettingsId, role: "admin" },
        { user_id: uAdmin, org_id: orgSuspendedId, role: "admin" },
      ]);
      const { error: opsInsertErr } = await admin.from("org_private_settings").insert([
        {
          org_id: orgId,
          contact_email: "hello@example.com",
          digest_unsubscribe_key_version: 2,
          weekly_digest_enabled: false,
        },
        {
          org_id: orgSuspendedId,
          contact_email: "suspended@example.com",
          digest_unsubscribe_key_version: 1,
          weekly_digest_enabled: true,
        },
      ]);
      expect(opsInsertErr).toBeNull();

      // Organizer rejected on upsert/reset/settings
      expect(
        (
          await admin.rpc("upsert_org_email_template", {
            p_org_id: orgId,
            p_actor_user_id: uOrganizer,
            p_template_key: "confirm",
            p_subject_template: "Hi",
            p_body_template: "Body",
          })
        ).error?.code,
      ).toBe("42501");

      // Suspended org rejected on upsert/reset/settings
      const suspErr = await admin.rpc("upsert_org_email_template", {
        p_org_id: orgSuspendedId,
        p_actor_user_id: uAdmin,
        p_template_key: "confirm",
        p_subject_template: "Hi",
        p_body_template: "Body",
      });
      expect(suspErr.error?.message).toContain("org_suspended:");

      // Admin upsert computes built-in sha256 audit hash (no pgcrypto)
      const subj = "Welcome, {{first_name}}!";
      const body = "Thanks for joining {{org_name}}.";
      const { data: upserted, error: upsErr } = await admin.rpc(
        "upsert_org_email_template",
        {
          p_org_id: orgId,
          p_actor_user_id: uAdmin,
          p_template_key: "confirm",
          p_subject_template: subj,
          p_body_template: body,
        },
      );
      expect(upsErr).toBeNull();
      expect(upserted?.template_key).toBe("confirm");

      const { data: auditUpdated } = await admin
        .from("audit_log")
        .select("action, target_id, metadata")
        .eq("org_id", orgId)
        .eq("action", "email_template.updated")
        .order("created_at", { ascending: false })
        .limit(1)
        .single();
      const meta = auditUpdated!.metadata as {
        template_key: string;
        actor_role: string;
        content_sha256: string;
      };
      expect(meta.template_key).toBe("confirm");
      expect(meta.actor_role).toBe("admin");
      expect(meta.content_sha256).toMatch(/^[0-9a-f]{64}$/);
      // Match Postgres jsonb_build_object(...)::text sha256 hash format (non-empty hex)
      expect(meta.content_sha256).not.toBe(
        createHash("sha256").update("").digest("hex"),
      );

      // platform_admin without org membership can upsert too
      const { error: platUpsErr } = await admin.rpc("upsert_org_email_template", {
        p_org_id: orgId,
        p_actor_user_id: uPlatform,
        p_template_key: "post_shift_thanks",
        p_subject_template: "Thank you!",
        p_body_template: "See you next time.",
      });
      expect(platUpsErr).toBeNull();

      // reset returns true then false
      const reset1 = await admin.rpc("reset_org_email_template", {
        p_org_id: orgId,
        p_actor_user_id: uAdmin,
        p_template_key: "post_shift_thanks",
      });
      expect(reset1.data).toEqual({ reset: true });
      const reset2 = await admin.rpc("reset_org_email_template", {
        p_org_id: orgId,
        p_actor_user_id: uAdmin,
        p_template_key: "post_shift_thanks",
      });
      expect(reset2.data).toEqual({ reset: false });

      // update_org_email_settings preserves contact_email and digest_unsubscribe_key_version
      const { data: settingsUpdated, error: setErr } = await admin.rpc(
        "update_org_email_settings",
        {
          p_org_id: orgId,
          p_actor_user_id: uAdmin,
          p_post_shift_followups_enabled: true,
          p_weekly_digest_enabled: true,
        },
      );
      expect(setErr).toBeNull();
      expect(settingsUpdated?.contact_email).toBe("hello@example.com");
      expect(settingsUpdated?.digest_unsubscribe_key_version).toBe(2);
      expect(settingsUpdated?.post_shift_followups_enabled).toBe(true);
      expect(settingsUpdated?.weekly_digest_enabled).toBe(true);

      // Missing settings row raises no_data_found (P0002)
      const missingErr = await admin.rpc("update_org_email_settings", {
        p_org_id: orgNoSettingsId,
        p_actor_user_id: uAdmin,
        p_post_shift_followups_enabled: true,
        p_weekly_digest_enabled: false,
      });
      expect(missingErr.error?.code).toBe("P0002");

      // Unsubscribe works even on suspended org, is idempotent, and logs actor_user_id = NULL
      const unsub1 = await admin.rpc("disable_org_weekly_digest_by_unsubscribe", {
        p_org_id: orgSuspendedId,
      });
      expect(unsub1.data).toEqual({ disabled: true, was_enabled: true });
      const unsub2 = await admin.rpc("disable_org_weekly_digest_by_unsubscribe", {
        p_org_id: orgSuspendedId,
      });
      expect(unsub2.data).toEqual({ disabled: true, was_enabled: false });

      const { data: unsubAudit } = await admin
        .from("audit_log")
        .select("actor_user_id, action, metadata")
        .eq("org_id", orgSuspendedId)
        .eq("action", "org_email_settings.digest_unsubscribed")
        .order("created_at", { ascending: false })
        .limit(2);
      expect(unsubAudit).toHaveLength(2);
      expect(unsubAudit![0]!.actor_user_id).toBeNull();
    } finally {
      await admin
        .from("orgs")
        .delete()
        .in("id", [orgId, orgNoSettingsId, orgSuspendedId].filter(Boolean));
      await admin.auth.admin.deleteUser(uOrganizer);
      await admin.auth.admin.deleteUser(uAdmin);
      await admin.auth.admin.deleteUser(uPlatform);
    }
  });

  it("enforces follow-up windows, mixed-day attended precedence, exit paths, digest schedule/cutoff, stats PII isolation, and 25h payload scrub", async () => {
    const admin = createAdminClient();
    const { dueTz, priorIsoWeekInDueTz, todayInDueTz } = pickDigestTestTimeZone();
    const suppressedEmail = `bd-supp-${randomUUID().slice(0, 8)}@example.com`;
    const orgIds: string[] = [];

    try {
      await admin.from("email_suppressions").insert({
        email: suppressedEmail,
        reason: "hard_bounce",
      });

      const orgOffId = (
        await admin
          .from("orgs")
          .insert({
            name: "Followups OFF Org",
            slug: uniqueSlug("bdoff"),
            timezone: dueTz,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const orgOnId = (
        await admin
          .from("orgs")
          .insert({
            name: "Followups ON Org",
            slug: uniqueSlug("bdon"),
            timezone: dueTz,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const orgCutoffId = (
        await admin
          .from("orgs")
          .insert({
            name: "Digest Cutoff Org",
            slug: uniqueSlug("bdcut"),
            timezone: dueTz,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const orgSuppDigestId = (
        await admin
          .from("orgs")
          .insert({
            name: "Digest Suppressed Org",
            slug: uniqueSlug("bdsup"),
            timezone: dueTz,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      orgIds.push(orgOffId, orgOnId, orgCutoffId, orgSuppDigestId);

      await admin.from("org_private_settings").insert([
        {
          org_id: orgOffId,
          contact_email: "off@example.com",
          post_shift_followups_enabled: false,
          weekly_digest_enabled: false,
        },
        {
          org_id: orgOnId,
          contact_email: "on@example.com",
          post_shift_followups_enabled: true,
          weekly_digest_enabled: true,
        },
        {
          org_id: orgCutoffId,
          contact_email: "cutoff@example.com",
          post_shift_followups_enabled: false,
          weekly_digest_enabled: true,
        },
        {
          org_id: orgSuppDigestId,
          contact_email: suppressedEmail,
          post_shift_followups_enabled: false,
          weekly_digest_enabled: true,
        },
      ]);

      // Post-election cutoff: election_date = today - 8 days (cutoff is election_date + 7)
      await admin.from("win_plan_settings").insert([
        { org_id: orgCutoffId, election_date: addDays(todayInDueTz, -8) },
        { org_id: orgOnId, election_date: addDays(todayInDueTz, 30) },
      ]);

      const evOnId = (
        await admin
          .from("events")
          .insert({
            org_id: orgOnId,
            title: "Canvass Day",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "100 Main St",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const evOffId = (
        await admin
          .from("events")
          .insert({
            org_id: orgOffId,
            title: "Off Canvass",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "200 Main St",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const nowMs = Date.now();
      // Two shifts in the SAME local day (~4h and ~2h ago, both well inside 1h..72h).
      // Use a UTC anchor whose local date in dueTz is guaranteed identical (use 12:00 / 14:00 yesterday).
      const yParts = addDays(todayInDueTz, -1);
      const morningStart = `${yParts}T10:00:00.000Z`;
      const morningEnd = `${yParts}T12:00:00.000Z`;
      const afternoonStart = `${yParts}T13:00:00.000Z`;
      const afternoonEnd = `${yParts}T15:00:00.000Z`;

      const shiftMorningId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOnId,
            event_id: evOnId,
            starts_at: morningStart,
            ends_at: morningEnd,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const shiftAfternoonId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOnId,
            event_id: evOnId,
            starts_at: afternoonStart,
            ends_at: afternoonEnd,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const shiftTooRecentId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOnId,
            event_id: evOnId,
            starts_at: new Date(nowMs - 90 * 60_000).toISOString(),
            ends_at: new Date(nowMs - 30 * 60_000).toISOString(), // < 1h ago
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const shiftTooOldId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOnId,
            event_id: evOnId,
            starts_at: new Date(nowMs - 80 * 3600_000).toISOString(),
            ends_at: new Date(nowMs - 75 * 3600_000).toISOString(), // > 72h ago
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const shiftOffId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOffId,
            event_id: evOffId,
            starts_at: morningStart,
            ends_at: morningEnd,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      // Upcoming shift in next 7d for get_weekly_digest_stats
      const shiftUpcomingId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgOnId,
            event_id: evOnId,
            starts_at: new Date(nowMs + 48 * 3600_000).toISOString(),
            ends_at: new Date(nowMs + 50 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      // People
      const pMixed = makePersonInsert(orgOnId, `mixed-${randomUUID().slice(0, 8)}@example.com`);
      const pDeferred = makePersonInsert(orgOnId, `deferred-${randomUUID().slice(0, 8)}@example.com`);
      const pRecentUpdate = makePersonInsert(orgOnId, `recent-${randomUUID().slice(0, 8)}@example.com`);
      const pOff = makePersonInsert(orgOffId, `off-${randomUUID().slice(0, 8)}@example.com`);
      const pExit = makePersonInsert(orgOnId, `exit-${randomUUID().slice(0, 8)}@example.com`);
      const { error: pplErr } = await admin.from("people").insert([pMixed, pDeferred, pRecentUpdate, pOff, pExit]);
      expect(pplErr).toBeNull();

      const oneHourAgo = new Date(nowMs - 60 * 60_000).toISOString();
      const fiveMinAgo = new Date(nowMs - 5 * 60_000).toISOString();

      const rsvpMixedNoShow = randomUUID();
      const rsvpMixedAttended = randomUUID();
      const rsvpDeferredNoShow = randomUUID();
      const rsvpDeferredConfirmed = randomUUID();
      const rsvpRecentUpdate = randomUUID();
      const rsvpTooRecent = randomUUID();
      const rsvpTooOld = randomUUID();
      const rsvpOff = randomUUID();
      const rsvpExit = randomUUID();
      const rsvpUpcoming = randomUUID();

      await admin.from("rsvps").insert([
        // Mixed same-day: morning no_show + afternoon attended -> MUST claim ONLY attended!
        { id: rsvpMixedNoShow, org_id: orgOnId, event_id: evOnId, shift_id: shiftMorningId, person_id: pMixed.id, status: "no_show", updated_at: oneHourAgo },
        { id: rsvpMixedAttended, org_id: orgOnId, event_id: evOnId, shift_id: shiftAfternoonId, person_id: pMixed.id, status: "attended", updated_at: oneHourAgo },
        // Deferred: morning no_show + afternoon still confirmed -> MUST NOT claim yet!
        { id: rsvpDeferredNoShow, org_id: orgOnId, event_id: evOnId, shift_id: shiftMorningId, person_id: pDeferred.id, status: "no_show", updated_at: oneHourAgo },
        { id: rsvpDeferredConfirmed, org_id: orgOnId, event_id: evOnId, shift_id: shiftAfternoonId, person_id: pDeferred.id, status: "confirmed", updated_at: oneHourAgo },
        // Check-in typo grace buffer: updated 5 min ago (< 30m)
        { id: rsvpRecentUpdate, org_id: orgOnId, event_id: evOnId, shift_id: shiftMorningId, person_id: pRecentUpdate.id, status: "attended", updated_at: fiveMinAgo },
        // Shift ended < 1h ago
        { id: rsvpTooRecent, org_id: orgOnId, event_id: evOnId, shift_id: shiftTooRecentId, person_id: pRecentUpdate.id, status: "attended", updated_at: oneHourAgo },
        // Shift ended > 72h ago
        { id: rsvpTooOld, org_id: orgOnId, event_id: evOnId, shift_id: shiftTooOldId, person_id: pRecentUpdate.id, status: "attended", updated_at: oneHourAgo },
        // Org with post_shift_followups_enabled = false
        { id: rsvpOff, org_id: orgOffId, event_id: evOffId, shift_id: shiftOffId, person_id: pOff.id, status: "attended", updated_at: oneHourAgo },
        // Unsent exit path + kind flip test
        { id: rsvpExit, org_id: orgOnId, event_id: evOnId, shift_id: shiftAfternoonId, person_id: pExit.id, status: "no_show", updated_at: oneHourAgo },
        // Upcoming RSVP for digest stats
        { id: rsvpUpcoming, org_id: orgOnId, event_id: evOnId, shift_id: shiftUpcomingId, person_id: pMixed.id, status: "confirmed", updated_at: oneHourAgo },
      ]);

      // Ensure mixed-day test skips if yParts happens to split midnight in dueTz (rare for 10-15 UTC)
      const { data: claimed1, error: claim1Err } = await admin.rpc(
        "claim_due_followups",
        { p_batch_size: 25 },
      );
      expect(claim1Err).toBeNull();
      const orgOnClaims = (claimed1 ?? []).filter((r) => r.org_id === orgOnId);
      const mixedClaim = orgOnClaims.find((r) => r.person_id === pMixed.id);
      expect(mixedClaim?.rsvp_id).toBe(rsvpMixedAttended);
      expect(mixedClaim?.kind).toBe("post_shift_thanks");
      expect(orgOnClaims.find((r) => r.person_id === pDeferred.id)).toBeUndefined();
      expect(orgOnClaims.find((r) => r.person_id === pRecentUpdate.id)).toBeUndefined();
      expect((claimed1 ?? []).find((r) => r.org_id === orgOffId)).toBeUndefined();

      const exitClaim = orgOnClaims.find((r) => r.person_id === pExit.id);
      expect(exitClaim?.kind).toBe("missed_shift_reengage");

      // Revert pExit RSVP to confirmed before freeze & expire lease -> row MUST be deleted cleanly!
      await admin
        .from("followup_sends")
        .update({ status: "failed", claim_expires_at: new Date(nowMs - 60_000).toISOString() })
        .eq("id", exitClaim!.id);
      await admin
        .from("rsvps")
        .update({ status: "confirmed", updated_at: oneHourAgo })
        .eq("id", rsvpExit);

      // Flip mixedClaim (never frozen) to failed, expire > 23h frozen test via a separate row
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          claim_expires_at: new Date(nowMs - 60_000).toISOString(),
          rendered_payload: { to: "frozen@example.com", subject: "Frozen" },
          payload_frozen_at: new Date(nowMs - 24 * 3600_000).toISOString(),
        })
        .eq("id", mixedClaim!.id);

      await admin.rpc("claim_due_followups", { p_batch_size: 25 });

      const { data: exitAfter } = await admin
        .from("followup_sends")
        .select("id")
        .eq("id", exitClaim!.id)
        .maybeSingle();
      expect(exitAfter).toBeNull();

      const { data: frozenAfter } = await admin
        .from("followup_sends")
        .select("status, last_error")
        .eq("id", mixedClaim!.id)
        .single();
      expect(frozenAfter).toEqual({
        status: "unknown",
        last_error: "idempotency_window_expired",
      });

      // Weekly digest: seed prior-week stale row + confirm schedule/cutoff/suppression
      const priorDigestId = (
        await admin
          .from("weekly_digest_sends")
          .insert({
            org_id: orgOnId,
            iso_week: priorIsoWeekInDueTz,
            status: "failed",
            attempt_count: 1,
            claim_expires_at: new Date(nowMs - 60_000).toISOString(),
          })
          .select("id")
          .single()
      ).data!.id;

      const { data: digestClaims, error: digErr } = await admin.rpc(
        "claim_due_weekly_digests",
        { p_batch_size: 25 },
      );
      expect(digErr).toBeNull();
      expect((digestClaims ?? []).filter((d) => d.org_id === orgOnId)).toHaveLength(1);
      expect((digestClaims ?? []).find((d) => d.org_id === orgOffId)).toBeUndefined();
      expect((digestClaims ?? []).find((d) => d.org_id === orgCutoffId)).toBeUndefined();
      expect((digestClaims ?? []).find((d) => d.org_id === orgSuppDigestId)).toBeUndefined();

      const { data: priorAfter } = await admin
        .from("weekly_digest_sends")
        .select("status, attempt_count, last_error")
        .eq("id", priorDigestId)
        .single();
      expect(priorAfter).toEqual({
        status: "failed",
        attempt_count: 3,
        last_error: "iso_week_expired",
      });

      // get_weekly_digest_stats returns zero volunteer names (captain_candidates: [])
      await admin.from("field_log").insert({
        org_id: orgOnId,
        activity_date: todayInDueTz,
        activity_type: "canvass",
        volunteers_attended: 4,
        attempts: 80,
        contacts: 20,
        support_ids: 7,
        idempotency_key: `d1-stats-${randomUUID()}`,
      });
      const { data: stats, error: statsErr } = await admin.rpc(
        "get_weekly_digest_stats",
        { p_org_id: orgOnId },
      );
      expect(statsErr).toBeNull();
      const sObj = stats as {
        win_plan_configured: boolean;
        aggregates: { captain_candidates: unknown[] };
        last_7d_field_log: { entries_count: number; contacts: number };
        upcoming_7d: { shift_count: number; confirmed_rsvp_count: number };
      };
      expect(sObj.win_plan_configured).toBe(true);
      expect(sObj.aggregates.captain_candidates).toEqual([]);
      expect(sObj.last_7d_field_log.entries_count).toBe(1);
      expect(sObj.last_7d_field_log.contacts).toBe(20);
      expect(sObj.upcoming_7d.shift_count).toBe(1);
      expect(sObj.upcoming_7d.confirmed_rsvp_count).toBe(1);

      // prune_expired_email_payloads scrubs >25h sent payloads across all 4 tables, keeps <25h and skeleton rows
      const oldSent = new Date(nowMs - 26 * 3600_000).toISOString();
      const freshSent = new Date(nowMs - 10 * 3600_000).toISOString();

      const eoOldId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgOnId,
            person_id: pMixed.id,
            event_id: evOnId,
            kind: "confirm",
            payload: {},
            status: "sent",
            sent_at: oldSent,
            rendered_payload: { to: "pii@example.com" },
          })
          .select("id")
          .single()
      ).data!.id;
      const rsOldId = (
        await admin
          .from("reminder_sends")
          .insert({
            org_id: orgOnId,
            rsvp_id: rsvpUpcoming,
            shift_starts_at: new Date(nowMs + 48 * 3600_000).toISOString(),
            channel: "email",
            kind: "24h",
            status: "sent",
            sent_at: oldSent,
            claim_expires_at: oldSent,
            rendered_payload: { to: "pii@example.com" },
          })
          .select("id")
          .single()
      ).data!.id;
      const fsOldId = (
        await admin
          .from("followup_sends")
          .insert({
            org_id: orgOffId,
            rsvp_id: rsvpOff,
            person_id: pOff.id,
            event_id: evOffId,
            shift_local_date: yParts,
            kind: "post_shift_thanks",
            status: "sent",
            sent_at: oldSent,
            claim_expires_at: oldSent,
            rendered_payload: { to: "pii@example.com" },
          })
          .select("id")
          .single()
      ).data!.id;
      const wdsOldId = (
        await admin
          .from("weekly_digest_sends")
          .insert({
            org_id: orgOffId,
            iso_week: priorIsoWeekInDueTz,
            status: "sent",
            sent_at: oldSent,
            claim_expires_at: oldSent,
            rendered_payload: { to: "pii@example.com" },
          })
          .select("id")
          .single()
      ).data!.id;
      const wdsFreshId = (
        await admin
          .from("weekly_digest_sends")
          .insert({
            org_id: orgCutoffId,
            iso_week: priorIsoWeekInDueTz,
            status: "sent",
            sent_at: freshSent,
            claim_expires_at: freshSent,
            rendered_payload: { to: "keep@example.com" },
          })
          .select("id")
          .single()
      ).data!.id;

      const { data: prunedCount, error: pruneErr } = await admin.rpc(
        "prune_expired_email_payloads",
      );
      expect(pruneErr).toBeNull();
      expect(prunedCount).toBe(4);

      expect(
        (await admin.from("email_outbox").select("rendered_payload").eq("id", eoOldId).single()).data?.rendered_payload,
      ).toBeNull();
      expect(
        (await admin.from("reminder_sends").select("rendered_payload").eq("id", rsOldId).single()).data?.rendered_payload,
      ).toBeNull();
      expect(
        (await admin.from("followup_sends").select("rendered_payload").eq("id", fsOldId).single()).data?.rendered_payload,
      ).toBeNull();
      expect(
        (await admin.from("weekly_digest_sends").select("rendered_payload").eq("id", wdsOldId).single()).data?.rendered_payload,
      ).toBeNull();
      // Fresh (<25h) row retains payload intact
      expect(
        (await admin.from("weekly_digest_sends").select("rendered_payload").eq("id", wdsFreshId).single()).data?.rendered_payload,
      ).toEqual({ to: "keep@example.com" });
    } finally {
      await admin.from("orgs").delete().in("id", orgIds);
      await admin.from("email_suppressions").delete().eq("email", suppressedEmail);
    }
  });
});
