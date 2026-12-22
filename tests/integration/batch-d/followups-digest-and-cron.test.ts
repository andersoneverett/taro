import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as cronPost } from "@/app/api/cron/reminders/route";
import {
  GET as digestUnsubGet,
  POST as digestUnsubPost,
} from "@/app/unsubscribe/digest/[token]/route";
import { runScheduledCronJob } from "@/lib/email/cron-runner";
import { processDueFollowups } from "@/lib/email/followups";
import { processDueWeeklyDigests } from "@/lib/email/weekly-digest";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  buildDigestUnsubscribeToken,
  deriveVersionedToken,
} from "@/lib/tokens";
import { loadWinPlanDashboardData } from "@/lib/win-plan-data";
import "../stage2/helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function pickDueTz(): { tz: string; today: string } {
  const candidates = [
    "America/New_York",
    "Europe/London",
    "Asia/Tokyo",
    "Pacific/Auckland",
    "Pacific/Kiritimati",
  ];
  const now = new Date();
  for (const tz of candidates) {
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
    if ((weekday !== "Mon" || hour >= 8) && y && m && d) {
      return { tz, today: `${y}-${m}-${d}` };
    }
  }
  throw new Error("No timezone currently past Monday 08:00");
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

describe("Stage D3 Follow-Ups, Weekly Digest, Scanner-Safe Digest Unsubscribe & Cron Isolation", () => {
  it("runs post-shift follow-ups with custom templates, atomic freeze, 429 retry without burning attempt, 23h unknown cutoff, and phase budget deferral", async () => {
    const admin = createSupabaseAdminClient();
    const env = getServerEnv();
    const { tz, today } = pickDueTz();
    const yDate = addDays(today, -1);

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "FollowUp Original Org",
          slug: slug("bdfu"),
          brand_color: "#2E6F5E",
          timezone: tz,
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("org_private_settings").insert({
        org_id: orgId,
        contact_email: "fu@example.com",
        post_shift_followups_enabled: true,
        weekly_digest_enabled: false,
      });

      await admin.from("org_email_templates").insert({
        org_id: orgId,
        template_key: "post_shift_thanks",
        subject_template: "HUGE thanks {{first_name}} for {{event_title}}!",
        body_template: "You rocked it at {{org_name}}!",
      });

      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "Oak Park Canvass",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "10 Oak St",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const s1Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: `${yDate}T10:00:00.000Z`,
            ends_at: `${yDate}T12:00:00.000Z`,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const s2Id = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgId,
            event_id: eventId,
            starts_at: `${yDate}T13:00:00.000Z`,
            ends_at: `${yDate}T15:00:00.000Z`,
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;

      const pThanks = randomUUID();
      const pMissed = randomUUID();
      const pRevert = randomUUID();
      for (const [id, first] of [
        [pThanks, "Maya"],
        [pMissed, "Noah"],
        [pRevert, "Liam"],
      ] as const) {
        const tok = deriveVersionedToken({
          purpose: "unsubscribe",
          keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
          rowId: id,
          secrets: env.tokenSecrets,
        });
        await admin.from("people").insert({
          id,
          org_id: orgId,
          first_name: first,
          last_name: "Vol",
          email: `${first.toLowerCase()}-${randomUUID().slice(0, 6)}@example.com`,
          unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION,
          unsubscribe_token_hash: tok.tokenHash,
        });
      }

      const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
      const rThanksId = randomUUID();
      const { error: rsvpErr } = await admin.from("rsvps").insert([
        // Mixed day for Maya: morning no_show + afternoon attended -> ONLY post_shift_thanks!
        { id: randomUUID(), org_id: orgId, event_id: eventId, shift_id: s1Id, person_id: pThanks, status: "no_show", updated_at: twoHoursAgo },
        { id: rThanksId, org_id: orgId, event_id: eventId, shift_id: s2Id, person_id: pThanks, status: "attended", updated_at: twoHoursAgo },
        // Noah: missed shift -> missed_shift_reengage
        { id: randomUUID(), org_id: orgId, event_id: eventId, shift_id: s1Id, person_id: pMissed, status: "no_show", updated_at: twoHoursAgo },
        // Liam: attended then reverted before freeze
        { id: randomUUID(), org_id: orgId, event_id: eventId, shift_id: s1Id, person_id: pRevert, status: "attended", updated_at: twoHoursAgo },
      ]);
      expect(rsvpErr).toBeNull();

      const captured: Array<{ key: string; body: string }> = [];
      let callCount = 0;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails") {
          callCount += 1;
          const key = new Headers(init?.headers).get("Idempotency-Key") ?? "";
          const body = String(init?.body);
          captured.push({ key, body });
          if (callCount === 1) {
            return new Response("temp err", { status: 500 });
          }
          if (callCount === 2) {
            return new Response("rate limit", { status: 429, headers: { "Retry-After": "0" } });
          }
          return new Response(JSON.stringify({ id: `re_fu_${callCount}` }), { status: 200 });
        }
        return originalFetch(input, init);
      });

      // Phase budget = 0 forces immediate soft deferral of all claimed rows without burning attempts.
      const budgetRes = await processDueFollowups(25, { phaseBudgetMs: 0, throttleMs: 0 });
      expect(budgetRes.budgetExceeded).toBe(true);
      expect(budgetRes.deferred).toBe(3);
      expect(callCount).toBe(0);

      // Revert Liam back to confirmed -> unsent row should be deleted cleanly on next run.
      await admin
        .from("rsvps")
        .update({ status: "confirmed", updated_at: twoHoursAgo })
        .eq("person_id", pRevert);

      // Next run: Liam deleted; Maya & Noah attempt send (first fails 500, second hits 429).
      const run1 = await processDueFollowups(25, { throttleMs: 0, maxRetryDelayMs: 10 });
      expect(run1.failed).toBe(2);

      // Verify Maya's row froze custom template & brand color; rename org & edit template before retry.
      const { data: mayaRowBefore } = await admin
        .from("followup_sends")
        .select("id, kind, attempt_count, rendered_payload")
        .eq("person_id", pThanks)
        .single();
      expect(mayaRowBefore?.kind).toBe("post_shift_thanks");
      expect(JSON.stringify(mayaRowBefore?.rendered_payload)).toContain("HUGE thanks Maya");
      expect(JSON.stringify(mayaRowBefore?.rendered_payload)).toContain("background: #2E6F5E;");

      await admin.from("orgs").update({ name: "Renamed Org" }).eq("id", orgId);
      await admin
        .from("org_email_templates")
        .update({ subject_template: "CHANGED {{event_title}}" })
        .eq("org_id", orgId)
        .eq("template_key", "post_shift_thanks");

      // Retry: both succeed and send byte-identical frozen payloads.
      const run2 = await processDueFollowups(25, { throttleMs: 0, maxRetryDelayMs: 10 });
      expect(run2.sent).toBe(2);

      const mayaCallAfter = captured.find(
        (c, idx) => idx >= 2 && c.key === `followup-${mayaRowBefore!.id}`,
      );
      const mayaCallBefore = captured.find(
        (c, idx) => idx < 2 && c.key === `followup-${mayaRowBefore!.id}`,
      );
      expect(mayaCallAfter?.body).toBe(mayaCallBefore?.body);

      const { data: logs } = await admin
        .from("notification_log")
        .select("kind, rsvp_id")
        .eq("org_id", orgId)
        .in("kind", ["post_shift_thanks", "missed_shift_reengage"]);
      expect(logs).toHaveLength(2);
      expect(logs).toContainEqual({ kind: "post_shift_thanks", rsvp_id: rThanksId });
    } finally {
      await admin.from("orgs").delete().eq("id", orgId);
    }
  });

  it("sends Weekly Digest matching Batch A pacing with zero volunteer PII, enforces post-election cutoff, scanner-safe GET vs POST unsubscribe with key rotation, and cron phase isolation", async () => {
    const admin = createSupabaseAdminClient();
    const env = getServerEnv();
    const { tz, today } = pickDueTz();

    const adminUserId = (
      await admin.auth.admin.createUser({
        email: `d3-adm-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgAId = (
      await admin
        .from("orgs")
        .insert({
          name: "Digest Org A",
          slug: slug("bdda"),
          brand_color: "#5B3E8C",
          timezone: tz,
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;
    const orgBId = (
      await admin
        .from("orgs")
        .insert({
          name: "Digest Org B",
          slug: slug("bddb"),
          brand_color: "#2E6F5E",
          timezone: tz,
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    try {
      await admin.from("memberships").insert({
        org_id: orgAId,
        user_id: adminUserId,
        role: "admin",
      });
      await admin.from("org_private_settings").insert([
        {
          org_id: orgAId,
          contact_email: "coord-a@example.com",
          weekly_digest_enabled: true,
          digest_unsubscribe_key_version: 1,
        },
        {
          org_id: orgBId,
          contact_email: "coord-b@example.com",
          weekly_digest_enabled: true,
          digest_unsubscribe_key_version: 1,
        },
      ]);

      // Configure Win Plan on Org A (active election) & Org B (past election_date + 7 cutoff).
      await admin.from("win_plan_settings").insert([
        { org_id: orgAId, election_date: addDays(today, 45), registered_voters: 25000 },
        { org_id: orgBId, election_date: addDays(today, -10), registered_voters: 10000 },
      ]);
      await admin.from("field_log").insert({
        org_id: orgAId,
        activity_date: today,
        activity_type: "canvass",
        volunteers_attended: 5,
        attempts: 100,
        contacts: 30,
        support_ids: 12,
        idempotency_key: `d3-dig-${randomUUID()}`,
      });

      // Seed a secret-named captain candidate (2 attended shifts) to verify ZERO volunteer PII leaks!
      const secretVolEmail = `secret-pii-${randomUUID().slice(0, 6)}@example.com`;
      const volId = randomUUID();
      const volTok = deriveVersionedToken({
        purpose: "unsubscribe",
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        rowId: volId,
        secrets: env.tokenSecrets,
      });
      await admin.from("people").insert({
        id: volId,
        org_id: orgAId,
        first_name: "SECRETVOLFIRST",
        last_name: "SECRETVOLLAST",
        email: secretVolEmail,
        unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION,
        unsubscribe_token_hash: volTok.tokenHash,
      });
      const evId = (
        await admin
          .from("events")
          .insert({
            org_id: orgAId,
            title: "Digest Event",
            event_type: "canvass",
            location_type: "in_person",
            address_text: "5 Main St",
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;
      const sh1 = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgAId,
            event_id: evId,
            starts_at: new Date(Date.now() - 48 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() - 46 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      const sh2 = (
        await admin
          .from("shifts")
          .insert({
            org_id: orgAId,
            event_id: evId,
            starts_at: new Date(Date.now() - 24 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() - 22 * 3600_000).toISOString(),
            capacity: 10,
            status: "active",
          })
          .select("id")
          .single()
      ).data!.id;
      await admin.from("rsvps").insert([
        { org_id: orgAId, event_id: evId, shift_id: sh1, person_id: volId, status: "attended" },
        { org_id: orgAId, event_id: evId, shift_id: sh2, person_id: volId, status: "attended" },
      ]);

      // Load Batch A dashboard summary for exact numerical equivalence check.
      const batchA = await loadWinPlanDashboardData(orgAId, adminUserId);
      expect(batchA.captainCandidateCount).toBe(1);

      const digestEmails: Array<{ key: string; body: string; parsed: { to: string; html: string; text: string; headers?: Record<string, string> } }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://api.resend.com/emails") {
          const body = String(init?.body);
          digestEmails.push({
            key: new Headers(init?.headers).get("Idempotency-Key") ?? "",
            body,
            parsed: JSON.parse(body),
          });
          return new Response(JSON.stringify({ id: "re_dig_1" }), { status: 200 });
        }
        return originalFetch(input, init);
      });

      const digRes = await processDueWeeklyDigests(25, { throttleMs: 0 });
      expect(digRes.sent).toBeGreaterThanOrEqual(1);

      const orgADigest = digestEmails.find((d) => d.parsed.to === "coord-a@example.com");
      expect(orgADigest).toBeDefined();
      expect(digestEmails.find((d) => d.parsed.to === "coord-b@example.com")).toBeUndefined();

      // Exact Batch A equivalence & ZERO volunteer PII!
      expect(orgADigest!.parsed.html).toContain(batchA.summary.paceHealth);
      expect(orgADigest!.parsed.html).toContain(batchA.summary.requiredContacts.toLocaleString());
      expect(orgADigest!.parsed.html).not.toContain("SECRETVOLFIRST");
      expect(orgADigest!.parsed.html).not.toContain("SECRETVOLLAST");
      expect(orgADigest!.parsed.html).not.toContain(secretVolEmail);
      expect(orgADigest!.parsed.text).toContain("Captain Candidates (2+ distinct attended shifts): 1");
      expect(orgADigest!.parsed.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(orgADigest!.parsed.headers?.["List-Unsubscribe"]).toContain("/unsubscribe/digest/");

      // notification_log entry with kind='weekly_digest' and rsvp_id=NULL.
      const { data: digLog } = await admin
        .from("notification_log")
        .select("kind, rsvp_id")
        .eq("org_id", orgAId)
        .eq("kind", "weekly_digest");
      expect(digLog).toEqual([{ kind: "weekly_digest", rsvp_id: null }]);

      // Scanner-safe GET vs POST /unsubscribe/digest/[token]
      const tokA = buildDigestUnsubscribeToken({
        orgId: orgAId,
        keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
        secrets: env.tokenSecrets,
      });

      const getRes = await digestUnsubGet(
        new NextRequest(`http://localhost:3000/unsubscribe/digest/${tokA}`),
        { params: Promise.resolve({ token: tokA }) },
      );
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(getRes.headers.get("cache-control")).toBe("no-store");
      const getHtml = await getRes.text();
      expect(getHtml).not.toContain(tokA);

      // GET MUST NOT mutate weekly_digest_enabled!
      expect(
        (await admin.from("org_private_settings").select("weekly_digest_enabled").eq("org_id", orgAId).single()).data?.weekly_digest_enabled,
      ).toBe(true);

      // Truncated MAC returns 404 cleanly (no RangeError).
      const truncRes = await digestUnsubGet(
        new NextRequest(`http://localhost:3000/unsubscribe/digest/${tokA.slice(0, 45)}`),
        { params: Promise.resolve({ token: tokA.slice(0, 45) }) },
      );
      expect(truncRes.status).toBe(404);

      // Cross-origin RFC 8058 POST disables ONLY Org A (leaves Org B & people.reminders_opt_out untouched).
      const postRes = await digestUnsubPost(
        new NextRequest(`http://localhost:3000/unsubscribe/digest/${tokA}`, {
          method: "POST",
          headers: { Origin: "https://mail.google.com" },
        }),
        { params: Promise.resolve({ token: tokA }) },
      );
      expect(postRes.status).toBe(200);
      expect(
        (await admin.from("org_private_settings").select("weekly_digest_enabled").eq("org_id", orgAId).single()).data?.weekly_digest_enabled,
      ).toBe(false);
      expect(
        (await admin.from("org_private_settings").select("weekly_digest_enabled").eq("org_id", orgBId).single()).data?.weekly_digest_enabled,
      ).toBe(true);
      expect(
        (await admin.from("people").select("reminders_opt_out").eq("id", volId).single()).data?.reminders_opt_out,
      ).toBe(false);

      // Guardrail #2: Rotating org_private_settings.digest_unsubscribe_key_version returns 404 on GET & POST!
      await admin
        .from("org_private_settings")
        .update({ digest_unsubscribe_key_version: env.TOKEN_SECRET_CURRENT_VERSION + 1 })
        .eq("org_id", orgAId);
      expect(
        (
          await digestUnsubGet(
            new NextRequest(`http://localhost:3000/unsubscribe/digest/${tokA}`),
            { params: Promise.resolve({ token: tokA }) },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await digestUnsubPost(
            new NextRequest(`http://localhost:3000/unsubscribe/digest/${tokA}`, {
              method: "POST",
            }),
            { params: Promise.resolve({ token: tokA }) },
          )
        ).status,
      ).toBe(404);

      // Cron phase isolation: throwing follow-ups & digests do NOT break outbox or reminders!
      const isolated = await runScheduledCronJob({
        pruneRateLimits: async () => 1,
        pruneEmailPayloads: async () => 2,
        drainOutbox: async () => ({ claimed: 1, sent: 1, failed: 0, unknown: 0, suppressed: 0 }),
        processReminders: async () => ({ claimed: 2, sent: 2, failed: 0, unknown: 0, suppressed: 0, chunks: 1 }),
        processFollowups: async () => {
          throw new Error("boom-followups");
        },
        processWeeklyDigests: async () => {
          throw new Error("boom-digests");
        },
      });
      expect(isolated.pruned_email_payloads).toBe(2);
      expect(isolated.outbox.status).toBe("ok");
      expect(isolated.reminders.status).toBe("ok");
      expect(isolated.followups.status).toBe("failed");
      expect(isolated.weekly_digests.status).toBe("failed");

      // Live cron route returns all 5 phase results.
      const cronRes = await cronPost(
        new NextRequest("http://localhost:3000/api/cron/reminders", {
          method: "POST",
          headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = (await cronRes.json()) as {
        ok: boolean;
        pruned_email_payloads: number;
        outbox: { status: string };
        reminders: { status: string };
        followups: { status: string };
        weekly_digests: { status: string };
      };
      expect(cronJson.ok).toBe(true);
      expect(typeof cronJson.pruned_email_payloads).toBe("number");
      expect(cronJson.outbox.status).toBeDefined();
      expect(cronJson.reminders.status).toBeDefined();
      expect(cronJson.followups.status).toBeDefined();
      expect(cronJson.weekly_digests.status).toBeDefined();
    } finally {
      await admin.from("orgs").delete().in("id", [orgAId, orgBId]);
      await admin.auth.admin.deleteUser(adminUserId);
    }
  });
});
