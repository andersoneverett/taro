import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makePersonInsert, uniqueSlug, withPgClient } from "./helpers";

const ALL_16_TABLES = [
  "orgs",
  "org_private_settings",
  "platform_admins",
  "memberships",
  "events",
  "event_private_details",
  "shifts",
  "people",
  "email_suppressions",
  "rsvps",
  "event_manage_tokens",
  "email_outbox",
  "reminder_sends",
  "notification_log",
  "rate_limits",
  "audit_log",
];

describe("Stage 1 schema constraints, composite FKs, and indexes", () => {
  it("creates all 16 public tables with RLS enabled", async () => {
    await withPgClient(async (pg) => {
      const result = await pg.query<{ tablename: string; rowsecurity: boolean }>(
        `SELECT tablename, rowsecurity
         FROM pg_catalog.pg_tables
         WHERE schemaname = 'public'
           AND tablename = ANY($1::text[])
         ORDER BY tablename`,
        [ALL_16_TABLES],
      );

      expect(result.rows.map((r) => r.tablename)).toEqual(
        [...ALL_16_TABLES].sort(),
      );
      for (const row of result.rows) {
        expect(row.rowsecurity).toBe(true);
      }
    });
  });

  it("enforces org slug format, reserved slugs, brand_color hex, https URLs, and IANA timezone trigger", async () => {
    await withPgClient(async (pg) => {
      const validSlug = uniqueSlug("valid-org");

      // Invalid slug formats and reserved slugs
      for (const badSlug of ["a", "-bad", "BadCase", "admin", "api", "m", "unsubscribe", "robots"]) {
        await expect(
          pg.query(
            `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Bad', $1, 'America/New_York')`,
            [badSlug],
          ),
        ).rejects.toThrow();
      }

      // Invalid brand_color
      await expect(
        pg.query(
          `INSERT INTO public.orgs (name, slug, brand_color, timezone) VALUES ('Bad', $1, 'purple', 'America/New_York')`,
          [uniqueSlug("badcolor")],
        ),
      ).rejects.toThrow();

      // Non-HTTPS URLs
      await expect(
        pg.query(
          `INSERT INTO public.orgs (name, slug, logo_url, timezone) VALUES ('Bad', $1, 'http://example.com/logo.png', 'America/New_York')`,
          [uniqueSlug("badlogo")],
        ),
      ).rejects.toThrow();

      await expect(
        pg.query(
          `INSERT INTO public.orgs (name, slug, external_donate_url, timezone) VALUES ('Bad', $1, 'javascript:alert(1)', 'America/New_York')`,
          [uniqueSlug("baddona")],
        ),
      ).rejects.toThrow();

      // Invalid IANA timezone (trigger check)
      await expect(
        pg.query(
          `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Bad', $1, 'Mars/Olympus_Mons')`,
          [uniqueSlug("badtz")],
        ),
      ).rejects.toThrow(/Invalid IANA timezone/);

      // Valid insert succeeds
      const inserted = await pg.query<{ id: string }>(
        `INSERT INTO public.orgs (name, slug, brand_color, timezone, logo_url, external_donate_url)
         VALUES ('Valid Org', $1, '#5B3E8C', 'America/New_York', 'https://example.com/logo.png', 'https://example.com/donate')
         RETURNING id`,
        [validSlug],
      );
      const orgId = inserted.rows[0]!.id;

      // Cleanup
      await pg.query(`DELETE FROM public.orgs WHERE id = $1`, [orgId]);
    });
  });

  it("rejects cross-tenant composite FK inserts across tenant tables", async () => {
    await withPgClient(async (pg) => {
      const orgA = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Org A', $1, 'America/New_York') RETURNING id`,
          [uniqueSlug("orga")],
        )
      ).rows[0]!.id;
      const orgB = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Org B', $1, 'America/Chicago') RETURNING id`,
          [uniqueSlug("orgb")],
        )
      ).rows[0]!.id;

      try {
        const eventA = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.events (org_id, title, event_type, location_type, status)
             VALUES ($1, 'Event A', 'canvass', 'in_person', 'published') RETURNING id`,
            [orgA],
          )
        ).rows[0]!.id;
        const shiftA = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.shifts (event_id, org_id, starts_at, ends_at, capacity)
             VALUES ($1, $2, now() + interval '1 day', now() + interval '1 day 2 hours', 5) RETURNING id`,
            [eventA, orgA],
          )
        ).rows[0]!.id;
        const personA = makePersonInsert(orgA, `a-${randomUUID()}@example.com`);
        await pg.query(
          `INSERT INTO public.people (id, org_id, first_name, last_name, email, unsubscribe_key_version, unsubscribe_token_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            personA.id,
            personA.org_id,
            personA.first_name,
            personA.last_name,
            personA.email,
            personA.unsubscribe_key_version,
            personA.unsubscribe_token_hash,
          ],
        );

        // Cross-tenant event_private_details
        await expect(
          pg.query(
            `INSERT INTO public.event_private_details (event_id, org_id, join_url) VALUES ($1, $2, 'https://example.com/j')`,
            [eventA, orgB],
          ),
        ).rejects.toThrow();

        // Cross-tenant shifts
        await expect(
          pg.query(
            `INSERT INTO public.shifts (event_id, org_id, starts_at, ends_at)
             VALUES ($1, $2, now() + interval '2 days', now() + interval '2 days 1 hour')`,
            [eventA, orgB],
          ),
        ).rejects.toThrow();

        // Cross-tenant rsvps
        await expect(
          pg.query(
            `INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
             VALUES ($1, $2, $3, $4, 'confirmed')`,
            [orgB, eventA, shiftA, personA.id],
          ),
        ).rejects.toThrow();

        // Cross-tenant event_manage_tokens
        await expect(
          pg.query(
            `INSERT INTO public.event_manage_tokens (id, org_id, event_id, person_id, token_hash)
             VALUES ($1, $2, $3, $4, $5)`,
            [randomUUID(), orgB, eventA, personA.id, `hash-${randomUUID()}`],
          ),
        ).rejects.toThrow();

        // Cross-tenant email_outbox
        await expect(
          pg.query(
            `INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
             VALUES ($1, $2, $3, 'confirm', '{}'::jsonb)`,
            [orgB, personA.id, eventA],
          ),
        ).rejects.toThrow();

        // Insert valid RSVP in org A to test reminder_sends & notification_log cross-tenant FKs
        const rsvpA = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
             VALUES ($1, $2, $3, $4, 'confirmed') RETURNING id`,
            [orgA, eventA, shiftA, personA.id],
          )
        ).rows[0]!.id;

        await expect(
          pg.query(
            `INSERT INTO public.reminder_sends (org_id, rsvp_id, shift_starts_at, channel, kind, claim_expires_at)
             VALUES ($1, $2, now() + interval '1 day', 'email', '24h', now() + interval '5 minutes')`,
            [orgB, rsvpA],
          ),
        ).rejects.toThrow();

        await expect(
          pg.query(
            `INSERT INTO public.notification_log (org_id, rsvp_id, channel, kind)
             VALUES ($1, $2, 'email', 'confirm')`,
            [orgB, rsvpA],
          ),
        ).rejects.toThrow();

        // Partial unique index on active rsvps allows cancelled + 1 active, rejects 2 active
        await expect(
          pg.query(
            `INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
             VALUES ($1, $2, $3, $4, 'attended')`,
            [orgA, eventA, shiftA, personA.id],
          ),
        ).rejects.toThrow();

        // Column-scoped ON DELETE SET NULL (rsvp_id) preserves org_id in notification_log
        const logId = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.notification_log (org_id, rsvp_id, channel, kind)
             VALUES ($1, $2, 'email', 'confirm') RETURNING id`,
            [orgA, rsvpA],
          )
        ).rows[0]!.id;

        await pg.query(`DELETE FROM public.rsvps WHERE id = $1`, [rsvpA]);

        const logAfter = await pg.query<{ org_id: string; rsvp_id: string | null }>(
          `SELECT org_id, rsvp_id FROM public.notification_log WHERE id = $1`,
          [logId],
        );
        expect(logAfter.rows[0]).toEqual({ org_id: orgA, rsvp_id: null });

        // audit_log survives org deletion with org_id = NULL
        const auditId = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.audit_log (org_id, action, target_type, target_id)
             VALUES ($1, 'org.test_delete', 'org', $1) RETURNING id`,
            [orgA],
          )
        ).rows[0]!.id;

        await pg.query(`DELETE FROM public.orgs WHERE id = $1`, [orgA]);

        const auditAfter = await pg.query<{ org_id: string | null }>(
          `SELECT org_id FROM public.audit_log WHERE id = $1`,
          [auditId],
        );
        expect(auditAfter.rows[0]).toEqual({ org_id: null });

        // Cleanup audit_log row
        await pg.query(`DELETE FROM public.audit_log WHERE id = $1`, [auditId]);
      } finally {
        await pg.query(`DELETE FROM public.orgs WHERE id = ANY($1::uuid[])`, [
          [orgA, orgB],
        ]);
      }
    });
  });

  it("enforces lowercase email checks on people and email_suppressions", async () => {
    await withPgClient(async (pg) => {
      const orgId = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Email Test', $1, 'America/New_York') RETURNING id`,
          [uniqueSlug("emailchk")],
        )
      ).rows[0]!.id;

      try {
        await expect(
          pg.query(
            `INSERT INTO public.people (id, org_id, first_name, last_name, email, unsubscribe_token_hash)
             VALUES ($1, $2, 'Up', 'Per', 'Upper@Example.com', $3)`,
            [randomUUID(), orgId, `h-${randomUUID()}`],
          ),
        ).rejects.toThrow();

        await expect(
          pg.query(
            `INSERT INTO public.email_suppressions (email, reason) VALUES ('Bounce@Example.com', 'hard_bounce')`,
          ),
        ).rejects.toThrow();
      } finally {
        await pg.query(`DELETE FROM public.orgs WHERE id = $1`, [orgId]);
      }
    });
  });
});
