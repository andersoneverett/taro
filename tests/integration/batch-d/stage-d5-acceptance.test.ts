import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drainSingleOutboxRow } from "@/lib/email/outbox";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { withPgClient } from "../../db/helpers";
import "../stage2/helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

describe("Stage D5 Batch D remaining acceptance checks", () => {
  it("keeps public_orgs, public_events, and public_shifts free of Batch D columns with security_barrier", async () => {
    await withPgClient(async (pg) => {
      const viewsRes = await pg.query<{
        relname: string;
        reloptions: string[] | null;
      }>(
        `SELECT c.relname, c.reloptions
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relkind = 'v'
           AND c.relname = ANY($1::text[])
         ORDER BY c.relname`,
        [["public_events", "public_orgs", "public_shifts"]],
      );
      expect(viewsRes.rows).toHaveLength(3);
      for (const view of viewsRes.rows) {
        const opts = view.reloptions ?? [];
        expect(opts).toContain("security_invoker=false");
        expect(opts).toContain("security_barrier=true");
      }

      const leakedCols = await pg.query<{
        table_name: string;
        column_name: string;
      }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = ANY($1::text[])
           AND (
             column_name ILIKE '%email_template%'
             OR column_name ILIKE '%followup%'
             OR column_name ILIKE '%weekly_digest%'
             OR column_name ILIKE '%post_shift%'
           )`,
        [["public_events", "public_orgs", "public_shifts"]],
      );
      expect(leakedCols.rows).toEqual([]);
    });
  });

  it("updates follow-up kind on RSVP status flip before freeze, never resends after sent, and falls back to default template on outbox template-lookup failure", async () => {
    const admin = createSupabaseAdminClient();
    const env = getServerEnv();
    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage D5 Acceptance Org",
          slug: slug("bdd5"),
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("org_private_settings").insert({
        org_id: orgId,
        contact_email: "d5@example.com",
        post_shift_followups_enabled: true,
        weekly_digest_enabled: false,
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "D5 Canvass",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "42 Park Ln",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const pastStart = new Date(Date.now() - 26 * 3600_000).toISOString();
      const pastEnd = new Date(Date.now() - 24 * 3600_000).toISOString();
      const shiftId = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: pastStart,
            ends_at: pastEnd,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const personId = randomUUID();
      const unsub = deriveVersionedToken({
        purpose: "unsubscribe",
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        rowId: personId,
        secrets: env.tokenSecrets,
      });
      await admin.from("people").insert({
        id: personId,
        org_id: orgId,
        first_name: "Casey",
        last_name: "Accept",
        email: `casey-${randomUUID().slice(0, 6)}@example.com`,
        unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION,
        unsubscribe_token_hash: unsub.tokenHash,
      });

      const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
      const rsvpId = (
        await admin
          .from("rsvps")
          .insert({
            org_id: orgId,
            event_id: eventId,
            shift_id: shiftId,
            person_id: personId,
            status: "no_show",
            updated_at: twoHoursAgo,
          })
          .select("id")
          .single()
      ).data!.id;

      // 1a. Initial claim picks missed_shift_reengage (unfrozen).
      const { data: claim1 } = await admin.rpc("claim_due_followups", {
        p_batch_size: 25,
      });
      const row1 = (claim1 ?? []).find((r) => r.rsvp_id === rsvpId);
      expect(row1?.kind).toBe("missed_shift_reengage");
      expect(row1?.payload_frozen_at).toBeNull();

      // 1b. Flip RSVP to attended BEFORE freeze & expire lease -> reclaimed kind updates to post_shift_thanks!
      await admin
        .from("followup_sends")
        .update({
          status: "failed",
          claim_expires_at: new Date(Date.now() - 60_000).toISOString(),
        })
        .eq("id", row1!.id);

      await withPgClient(async (pg) => {
        await pg.query(
          `UPDATE public.rsvps SET status = 'attended' WHERE id = $1`,
          [rsvpId],
        );
        // Bypass trg_rsvps_updated_at to simulate 30m+ grace buffer elapsed.
        await pg.query(`ALTER TABLE public.rsvps DISABLE TRIGGER USER`);
        await pg.query(
          `UPDATE public.rsvps SET updated_at = $2 WHERE id = $1`,
          [rsvpId, twoHoursAgo],
        );
        await pg.query(`ALTER TABLE public.rsvps ENABLE TRIGGER USER`);
      });

      const { data: claim2 } = await admin.rpc("claim_due_followups", {
        p_batch_size: 25,
      });
      const row2 = (claim2 ?? []).find((r) => r.rsvp_id === rsvpId);
      expect(row2?.id).toBe(row1!.id);
      expect(row2?.kind).toBe("post_shift_thanks");

      // 1c. Mark sent, then flip RSVP back to no_show -> MUST never claim/send a second email!
      await admin
        .from("followup_sends")
        .update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("id", row1!.id);

      await withPgClient(async (pg) => {
        await pg.query(`ALTER TABLE public.rsvps DISABLE TRIGGER USER`);
        await pg.query(
          `UPDATE public.rsvps SET status = 'no_show', updated_at = $2 WHERE id = $1`,
          [rsvpId, twoHoursAgo],
        );
        await pg.query(`ALTER TABLE public.rsvps ENABLE TRIGGER USER`);
      });

      const { data: claim3 } = await admin.rpc("claim_due_followups", {
        p_batch_size: 25,
      });
      expect((claim3 ?? []).filter((r) => r.org_id === orgId)).toEqual([]);

      // 2. Outbox template-lookup failure logs error (no PII) & falls back cleanly to V0.1 default.
      const outboxId = (
        await admin
          .from("email_outbox")
          .insert({
            org_id: orgId,
            person_id: personId,
            event_id: eventId,
            kind: "confirm",
            status: "pending",
            payload: {
              ics_method: "REQUEST",
              shift_ids: [shiftId],
              rsvp_ids: [rsvpId],
              shifts: [
                {
                  shift_id: shiftId,
                  sequence: 0,
                  starts_at: pastStart,
                  ends_at: pastEnd,
                },
              ],
            },
          })
          .select("id")
          .single()
      ).data!.id;

      const loggerSpy = vi.spyOn(logger, "error");
      let sentSubject = "";
      globalThis.fetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url.includes("/rest/v1/org_email_templates")) {
            return new Response(
              JSON.stringify({ code: "XX000", message: "simulated outage" }),
              {
                status: 500,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
          if (url === "https://api.resend.com/emails") {
            const parsed = JSON.parse(String(init?.body)) as { subject: string };
            sentSubject = parsed.subject;
            return new Response(JSON.stringify({ id: "re_fallback_ok" }), {
              status: 200,
            });
          }
          return originalFetch(input, init);
        },
      );

      const drainRes = await drainSingleOutboxRow(outboxId, { throttleMs: 0 });
      expect(drainRes.sent).toBe(1);
      expect(sentSubject).toBe("Confirmed: D5 Canvass (Stage D5 Acceptance Org)");
      expect(loggerSpy).toHaveBeenCalledWith(
        "Failed to load org_email_templates for outbox; falling back to defaults",
        expect.objectContaining({ code: "XX000" }),
      );
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });
});
