import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as manageGet } from "@/app/api/manage/[token]/route";
import { POST as cancelShiftPost } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/cancel/route";
import { PATCH as shiftPatch } from "@/app/api/orgs/[orgSlug]/events/[eventId]/shifts/[shiftId]/route";
import { GET as rosterCsvGet } from "@/app/api/orgs/[orgSlug]/events/[eventId]/export.csv/route";
import { DELETE as personDelete } from "@/app/api/orgs/[orgSlug]/people/[personId]/route";
import { POST as rsvpPost } from "@/app/api/public/[orgSlug]/events/[eventId]/rsvp/route";
import { POST as webhookPost } from "@/app/api/webhooks/resend/route";
import { POST as unsubscribePost } from "@/app/unsubscribe/[token]/route";
import { drainOutboxBatch } from "@/lib/email/outbox";
import { resetServerEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken } from "@/lib/tokens";
import {
  createAnonClient,
  createAuthClient,
  withPgClient,
} from "../../db/helpers";
import {
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const EXPECTED_PUBLIC_TABLES = [
  "audit_log",
  "broadcast_emails",
  "broadcast_sends",
  "call_queue_items",
  "call_results",
  "call_script_versions",
  "call_scripts",
  "call_sessions",
  "email_outbox",
  "email_quota_global",
  "email_quota_reservations",
  "email_suppressions",
  "event_hosts",
  "event_manage_tokens",
  "event_private_details",
  "event_series",
  "events",
  "field_log",
  "followup_sends",
  "memberships",
  "notification_log",
  "operator_view_sessions",
  "org_email_templates",
  "org_private_settings",
  "orgs",
  "pending_org_signups",
  "people",
  "people_imports",
  "person_accounts",
  "person_external_ids",
  "person_referral_aliases",
  "person_tags",
  "person_unsubscribe_aliases",
  "platform_admins",
  "rate_limits",
  "reminder_sends",
  "rsvps",
  "saved_segments",
  "shift_debriefs",
  "shift_waitlist_entries",
  "shifts",
  "storage_cleanup_queue",
  "support_messages",
  "supporter_activities",
  "supporter_tags",
  "weekly_digest_sends",
  "win_plan_settings",
] as const;

const EXPECTED_SECURITY_DEFINER_RPCS = [
  "assign_supporter_owner_and_next_action",
  "bulk_update_supporters",
  "cancel_broadcast_email",
  "cancel_event",
  "cancel_recurring_event_series",
  "cancel_rsvp",
  "cancel_shift",
  "cancel_supporter_rsvp_from_portal",
  "change_rsvp_shifts",
  "check_and_increment_rate_limit",
  "claim_broadcast_sends_batch",
  "claim_due_followups",
  "claim_due_reminders",
  "claim_due_weekly_digests",
  "claim_next_call_queue_item",
  "claim_outbox_batch",
  "claim_outbox_row",
  "clear_workspace_sample_data",
  "complete_broadcast_email_if_done",
  "create_broadcast_email",
  "create_call_script",
  "create_call_session",
  "create_event_host",
  "create_field_log_entry",
  "create_or_update_rsvp",
  "create_recurring_event_series",
  "create_saved_segment",
  "create_shift_debrief",
  "create_supporter_activity",
  "create_supporter_person",
  "create_supporter_tag",
  "delete_broadcast_email",
  "delete_field_log_entry",
  "delete_person_external_id",
  "delete_saved_segment",
  "delete_shift_debrief",
  "delete_supporter_activity",
  "delete_supporter_tag",
  "disable_org_weekly_digest_by_unsubscribe",
  "duplicate_event",
  "end_calling_session",
  "ensure_person_referral_code",
  "ensure_supporter_referral_code",
  "finalize_email_quota_reservation",
  "find_auth_user_id_by_email",
  "find_duplicate_people",
  "get_call_session_summary",
  "get_host_event_roster",
  "get_org_supporter_summary",
  "get_weekly_digest_stats",
  "get_win_plan_aggregates",
  "heartbeat_call_queue_lease",
  "host_record_walkin",
  "host_update_rsvp_attendance",
  "import_people_batch",
  "join_shift_waitlist",
  "link_verified_person_accounts",
  "list_org_admin_accessibility",
  "list_org_members",
  "list_org_supporters",
  "list_saved_segments_with_counts",
  "log_supporter_touch_with_followup",
  "merge_supporter_people",
  "populate_call_session_queue",
  "provision_self_serve_workspace",
  "prune_expired_email_payloads",
  "prune_expired_rate_limits",
  "queue_broadcast_email",
  "record_broadcast_webhook_event",
  "record_call_result",
  "record_walk_in",
  "release_call_queue_lease",
  "reschedule_supporter_rsvp_from_portal",
  "reserve_email_quota_for_outbox",
  "reset_org_email_template",
  "revoke_event_host",
  "rotate_person_referral_code",
  "seed_starter_segments_for_org",
  "set_person_tags",
  "transition_workspace_lifecycle",
  "update_broadcast_email",
  "update_call_script",
  "update_call_session",
  "update_field_log_entry",
  "update_member_capabilities",
  "update_org_email_settings",
  "update_recurring_event_series",
  "update_saved_segment",
  "update_shift_debrief",
  "update_shift_settings",
  "update_shift_times",
  "update_supporter_activity",
  "update_supporter_person",
  "update_supporter_profile_from_portal",
  "upsert_org_email_template",
  "upsert_person_external_id",
  "upsert_supporter_from_join_form",
  "upsert_win_plan_settings",
] as const;

function slug(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function buildSvixHeaders(rawBody: string, secret: string) {
  const base64Key = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(base64Key, "base64");
  const svixId = `msg_${randomUUID().slice(0, 8)}`;
  const svixTimestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "Content-Type": "application/json",
    "svix-id": svixId,
    "svix-timestamp": svixTimestamp,
    "svix-signature": `v1,${sig}`,
  };
}

describe("Stage 7 Full Acceptance & Security Audit", () => {
  it("audits every SECURITY DEFINER RPC in public (search_path + service_role-only grants) and blocks anon & authenticated PostgREST calls", async () => {
    await withPgClient(async (pg) => {
      const res = await pg.query<{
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
           AND p.prosecdef = true
         ORDER BY p.proname`,
      );

      expect(res.rows.map((r) => r.proname)).toEqual([
        ...EXPECTED_SECURITY_DEFINER_RPCS,
      ]);

      for (const row of res.rows) {
        const hasSafeSearchPath =
          row.proconfig?.includes("search_path=pg_catalog, public") ||
          row.proconfig?.includes("search_path=pg_catalog, public, pg_temp");
        expect(
          hasSafeSearchPath,
          `${row.proname} must set search_path = pg_catalog, public[, pg_temp]`,
        ).toBe(true);
        expect(row.pub_exec, `${row.proname} must revoke PUBLIC`).toBe(false);
        expect(row.anon_exec, `${row.proname} must revoke anon`).toBe(false);
        expect(row.auth_exec, `${row.proname} must revoke authenticated`).toBe(
          false,
        );
        expect(row.sr_exec, `${row.proname} must grant service_role`).toBe(true);
      }
    });

    // Live PostgREST verification for both anon AND authenticated (aal2 platform_admin).
    const admin = createSupabaseAdminClient();
    const platUserId = (
      await admin.auth.admin.createUser({
        email: `s7-plat-${randomUUID()}@example.com`,
        email_confirm: true,
      })
    ).data.user!.id;

    try {
      await admin.from("platform_admins").insert({ user_id: platUserId });
      const anon = createAnonClient();
      const auth = createAuthClient({ userId: platUserId, aal: "aal2" });
      const uid = randomUUID();

      const rpcCalls: Array<[string, Record<string, unknown>]> = [
        ["find_auth_user_id_by_email", { p_email: "nobody@example.com" }],
        ["list_org_members", { p_org_id: uid }],
        ["list_org_admin_accessibility", { p_org_id: uid }],
        ["duplicate_event", { p_org_id: uid, p_event_id: uid, p_actor_id: uid, p_new_shifts: [] }],
        ["update_shift_times", { p_org_id: uid, p_shift_id: uid, p_starts_at: new Date().toISOString(), p_ends_at: new Date(Date.now() + 3600_000).toISOString() }],
        ["cancel_shift", { p_org_id: uid, p_shift_id: uid }],
        ["cancel_event", { p_org_id: uid, p_event_id: uid }],
        ["check_and_increment_rate_limit", { p_key: "k", p_limit: 1, p_window_seconds: 60 }],
        ["create_or_update_rsvp", { p_org_id: uid, p_event_id: uid, p_person_id: uid, p_unsub_hash: "a".repeat(64), p_unsub_key_ver: 1, p_manage_token_id: uid, p_manage_hash: "b".repeat(64), p_manage_key_ver: 1, p_person_input: {}, p_shift_ids: [uid] }],
        ["cancel_rsvp", { p_manage_token_hash: "a".repeat(64), p_min_key_ver: 1, p_shift_id: uid }],
        ["change_rsvp_shifts", { p_manage_token_hash: "a".repeat(64), p_min_key_ver: 1, p_target_shift_ids: [uid] }],
        ["prune_expired_rate_limits", {}],
        ["claim_outbox_batch", { p_batch_size: 1 }],
        ["claim_outbox_row", { p_outbox_id: uid }],
        ["claim_due_reminders", { p_batch_size: 1 }],
        ["record_walk_in", { p_org_id: uid, p_event_id: uid, p_shift_id: uid, p_person_id: uid, p_unsub_hash: "a".repeat(64), p_unsub_key_ver: 1, p_person_input: {} }],
        ["get_win_plan_aggregates", { p_org_id: uid, p_actor_user_id: uid }],
        ["upsert_win_plan_settings", { p_org_id: uid, p_actor_user_id: uid, p_election_date: "2027-01-01", p_campaign_start_date: null, p_registered_voters: 50000, p_expected_turnout_pct: 0.3, p_win_threshold_pct: 0.52, p_baseline_support_pct: 0.42, p_target_contact_rate: 0.22, p_target_support_id_rate: 0.35, p_target_contacts_per_shift: 20, p_support_id_buffer: 1.15 }],
        ["create_field_log_entry", { p_org_id: uid, p_actor_user_id: uid, p_activity_date: "2026-12-20", p_activity_type: "canvass", p_volunteers_attended: 1, p_attempts: 10, p_contacts: 2, p_support_ids: 1, p_notes: "", p_event_id: null, p_shift_id: null, p_idempotency_key: "k" }],
        ["update_field_log_entry", { p_org_id: uid, p_id: uid, p_actor_user_id: uid, p_activity_date: "2026-12-20", p_activity_type: "canvass", p_volunteers_attended: 1, p_attempts: 10, p_contacts: 2, p_support_ids: 1, p_notes: "", p_event_id: null, p_shift_id: null }],
        ["delete_field_log_entry", { p_org_id: uid, p_id: uid, p_actor_user_id: uid }],
        ["upsert_org_email_template", { p_org_id: uid, p_actor_user_id: uid, p_template_key: "confirm", p_subject_template: "Hi", p_body_template: "Body" }],
        ["reset_org_email_template", { p_org_id: uid, p_actor_user_id: uid, p_template_key: "confirm" }],
        ["update_org_email_settings", { p_org_id: uid, p_actor_user_id: uid, p_post_shift_followups_enabled: false, p_weekly_digest_enabled: false }],
        ["disable_org_weekly_digest_by_unsubscribe", { p_org_id: uid }],
        ["prune_expired_email_payloads", {}],
        ["claim_due_followups", { p_batch_size: 1 }],
        ["claim_due_weekly_digests", { p_batch_size: 1 }],
        ["get_weekly_digest_stats", { p_org_id: uid }],
        ["create_supporter_person", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_first_name: "A", p_last_name: "B", p_email: "a@example.com", p_phone: null, p_notes: "", p_unsub_hash: "a".repeat(64), p_unsub_key_ver: 1 }],
        ["update_supporter_person", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_first_name: "A", p_last_name: "B", p_phone: null, p_notes: "" }],
        ["create_supporter_activity", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_activity_type: "yard_sign", p_status: "completed", p_occurred_on: "2026-12-20", p_title: "Yard sign", p_notes: "", p_amount_cents: null, p_visibility: "staff_only" }],
        ["update_supporter_activity", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_activity_id: uid, p_person_id: uid, p_status: "completed", p_occurred_on: "2026-12-20", p_title: "Yard sign", p_notes: "", p_amount_cents: null, p_visibility: "staff_only", p_activity_type: null }],
        ["delete_supporter_activity", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_activity_id: uid, p_person_id: uid }],
        ["update_member_capabilities", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_membership_id: uid, p_can_call_time: true }],
        ["link_verified_person_accounts", { p_user_id: uid, p_verified_email: "a@example.com" }],
        ["get_org_supporter_summary", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_lapsed_days: 30 }],
        ["list_org_supporters", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_search: null, p_type: null, p_lapsed_days: 30, p_page: 1, p_page_size: 25 }],
        ["upsert_person_external_id", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_system: "van", p_external_id: "12345" }],
        ["delete_person_external_id", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_system: "van" }],
        ["ensure_person_referral_code", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_code: "abcd1234ef" }],
        ["rotate_person_referral_code", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_new_code: null }],
        ["create_supporter_tag", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_name: "Tag", p_slug: "tag", p_color: "#5B3E8C" }],
        ["delete_supporter_tag", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_tag_id: uid }],
        ["set_person_tags", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_tag_ids: [] }],
        ["create_saved_segment", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_name: "Seg", p_description: "", p_filter_spec: {} }],
        ["update_saved_segment", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_segment_id: uid, p_name: "Seg", p_description: "", p_filter_spec: {} }],
        ["delete_saved_segment", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_segment_id: uid }],
        ["list_saved_segments_with_counts", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2" }],
        ["assign_supporter_owner_and_next_action", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_person_id: uid, p_owner_person_id: null, p_next_action_at: null, p_pipeline_stage: null }],
        ["create_call_script", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_script_type: "volunteer_recruitment", p_title: "Script", p_body: "Hello" }],
        ["update_call_script", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_script_id: uid }],
        ["create_call_session", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_session_type: "volunteer_recruitment", p_title: "Session" }],
        ["update_call_session", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_session_id: uid }],
        ["populate_call_session_queue", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_session_id: uid }],
        ["claim_next_call_queue_item", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_session_id: uid }],
        ["heartbeat_call_queue_lease", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_queue_item_id: uid }],
        ["release_call_queue_lease", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_queue_item_id: uid }],
        ["record_call_result", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_queue_item_id: uid, p_idempotency_key: "k1", p_disposition: "no_answer" }],
        ["get_call_session_summary", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_session_id: uid }],
        ["create_shift_debrief", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_debrief_date: "2026-12-20", p_turnout_vibe: "strong" }],
        ["update_shift_debrief", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_debrief_id: uid, p_debrief_date: "2026-12-20", p_turnout_vibe: "strong" }],
        ["delete_shift_debrief", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_debrief_id: uid }],
        ["import_people_batch", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_idempotency_key: "k1", p_filename: "test.csv", p_conflict_mode: "skip_existing" }],
        ["find_duplicate_people", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2" }],
        ["merge_supporter_people", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_primary_person_id: uid, p_secondary_person_id: uid }],
        ["create_broadcast_email", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_title: "T", p_subject: "S", p_body_markdown: "Body", p_audience_type: "event_attendees", p_event_id: uid, p_event_rsvp_scope: "confirmed" }],
        ["update_broadcast_email", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_broadcast_id: uid, p_title: "T", p_subject: "S", p_body_markdown: "Body", p_audience_type: "event_attendees", p_event_id: uid, p_event_rsvp_scope: "confirmed" }],
        ["delete_broadcast_email", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_broadcast_id: uid }],
        ["queue_broadcast_email", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_broadcast_id: uid, p_expected_updated_at: new Date().toISOString() }],
        ["cancel_broadcast_email", { p_org_id: uid, p_actor_user_id: uid, p_actor_aal: "aal2", p_broadcast_id: uid }],
        ["claim_broadcast_sends_batch", { p_limit: 1, p_per_org_cap: 1 }],
        ["complete_broadcast_email_if_done", { p_broadcast_id: uid }],
        ["record_broadcast_webhook_event", { p_event_type: "hard_bounce", p_provider_message_id: "msg_1" }],
        ["update_supporter_profile_from_portal", { p_org_id: uid, p_actor_user_id: uid, p_patch: {} }],
        ["cancel_supporter_rsvp_from_portal", { p_org_id: uid, p_actor_user_id: uid, p_rsvp_id: uid }],
        ["reschedule_supporter_rsvp_from_portal", { p_org_id: uid, p_actor_user_id: uid, p_rsvp_id: uid, p_target_shift_id: uid, p_manage_token_id: uid, p_manage_hash: "a".repeat(64), p_manage_key_ver: 1 }],
      ];

      for (const [name, args] of rpcCalls) {
        const anonRes = await anon.rpc(name as never, args as never);
        expect(anonRes.error, `anon must fail RPC ${name}`).not.toBeNull();

        const authRes = await auth.rpc(name as never, args as never);
        expect(authRes.error, `authenticated must fail RPC ${name}`).not.toBeNull();
      }
    } finally {
      await admin.auth.admin.deleteUser(platUserId);
    }
  });

  it("confirms zero Section 9 deferred Roadmap features leaked into schema, dependencies, or API routes", async () => {
    await withPgClient(async (pg) => {
      const tablesRes = await pg.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
      );
      expect(tablesRes.rows.map((r) => r.table_name)).toEqual([
        ...EXPECTED_PUBLIC_TABLES,
      ]);

      // DB constraints forbid host role and sms reminder channel.
      const hostErr = await pg
        .query(
          `INSERT INTO public.memberships (user_id, org_id, role)
           VALUES ($1, $2, 'host')`,
          [randomUUID(), randomUUID()],
        )
        .catch((e: { code?: string }) => e);
      expect((hostErr as { code?: string }).code).toBe("23514");

      const smsErr = await pg
        .query(
          `INSERT INTO public.notification_log (org_id, rsvp_id, channel, kind)
           VALUES ($1, NULL, 'sms', 'confirm')`,
          [randomUUID()],
        )
        .catch((e: { code?: string }) => e);
      expect((smsErr as { code?: string }).code).toBe("23514");
    });

    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(allDeps).not.toHaveProperty("twilio");

    const apiFiles = walkFiles(path.resolve(process.cwd(), "src/app/api"));
    const forbidden = /voter-file/i;
    for (const file of apiFiles) {
      const rel = path.relative(process.cwd(), file);
      expect(forbidden.test(rel), `Unexpected deferred route: ${rel}`).toBe(false);
    }

    // Verify Vercel cron config uses the required "crons" key (never "schedules").
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "vercel.json"), "utf8"),
    ) as { crons?: Array<{ path: string; schedule: string }>; schedules?: unknown };
    expect(vercelConfig.schedules).toBeUndefined();
    expect(vercelConfig.crons).toEqual([
      { path: "/api/cron/reminders", schedule: "*/15 * * * *" },
    ]);
  });

  it("verifies cross-stage E2E lifecycle (AT 3 + AT 6 + AT 10): 2-shift RSVP -> single email with 2 .ics -> shift edit SEQ:1 -> shift cancel SEQ:2 CANCEL -> POST unsubscribe -> hard bounce suppression", async () => {
    const admin = createSupabaseAdminClient();
    const orgSlug = slug("s7e2e");
    const organizerEmail = `s7-org-${randomUUID()}@example.com`;
    const organizerUserId = (
      await admin.auth.admin.createUser({
        email: organizerEmail,
        email_confirm: true,
      })
    ).data.user!.id;

    const orgId = (
      await admin
        .from("orgs")
        .insert({
          name: "Stage 7 E2E Org",
          slug: orgSlug,
          timezone: "America/New_York",
          status: "active",
        })
        .select("id")
        .single()
    ).data!.id;

    await admin
      .from("memberships")
      .insert({ org_id: orgId, user_id: organizerUserId, role: "organizer" });

    const volunteerEmail = `s7-vol-${randomUUID()}@example.com`.toLowerCase();

    try {
      const eventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgId,
            title: "E2E Town Hall",
            event_type: "meeting",
            location_type: "in_person",
            address_text: "777 Liberty St",
            address_public: true,
            visibility: "public",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const s1Start = new Date(Date.now() + 23 * 3600_000).toISOString();
      const s1End = new Date(Date.now() + 25 * 3600_000).toISOString();
      const s2Start = new Date(Date.now() + 23.5 * 3600_000).toISOString();
      const s2End = new Date(Date.now() + 25.5 * 3600_000).toISOString();

      const shift1Id = (
        await admin
          .from("shifts")
          .insert({ event_id: eventId, org_id: orgId, starts_at: s1Start, ends_at: s1End, capacity: 10, status: "active" })
          .select("id")
          .single()
      ).data!.id;
      const shift2Id = (
        await admin
          .from("shifts")
          .insert({ event_id: eventId, org_id: orgId, starts_at: s2Start, ends_at: s2End, capacity: 10, status: "active" })
          .select("id")
          .single()
      ).data!.id;

      const sentEmails: Array<{
        to: string;
        subject: string;
        text: string;
        attachments?: Array<{ filename: string; content: string }>;
      }> = [];

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url === "https://api.resend.com/emails") {
          const payload = JSON.parse(String(init?.body)) as (typeof sentEmails)[number];
          sentEmails.push(payload);
          return new Response(JSON.stringify({ id: `re_s7_${sentEmails.length}` }), { status: 200 });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      // 1. Visitor RSVPs for 2 shifts -> 1 email with 2 .ics attachments (SEQ:0, METHOD:REQUEST) + 1 /m/ link.
      const rsvpRes = await rsvpPost(
        new NextRequest(
          `http://localhost:3000/api/public/${orgSlug}/events/${eventId}/rsvp`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.70" },
            body: JSON.stringify({
              first_name: "Taylor",
              last_name: "Volunteer",
              email: volunteerEmail,
              shift_ids: [shift1Id, shift2Id],
              turnstile_token: "valid",
            }),
          },
        ),
        { params: Promise.resolve({ orgSlug, eventId }) },
      );
      expect(rsvpRes.status).toBe(201);
      const rsvpBody = (await rsvpRes.json()) as Record<string, unknown>;
      expect(rsvpBody).not.toHaveProperty("managePath");
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]!.attachments).toHaveLength(2);
      const icsShift1V0 = Buffer.from(sentEmails[0]!.attachments![0]!.content, "base64").toString("utf8");
      const icsShift2V0 = Buffer.from(sentEmails[0]!.attachments![1]!.content, "base64").toString("utf8");
      expect(icsShift1V0).toContain(`UID:${shift1Id}@`);
      expect(icsShift1V0).toContain("SEQUENCE:0\r\n");
      expect(icsShift1V0).toContain("METHOD:REQUEST\r\n");
      expect(icsShift2V0).toContain(`UID:${shift2Id}@`);
      expect(icsShift2V0).toContain("SEQUENCE:0\r\n");

      // Extract private manage link from the confirmation email (never from HTTP RSVP response).
      const manageLinkMatch = sentEmails[0]!.text.match(/\/m\/([A-Za-z0-9_-]+)/);
      expect(manageLinkMatch).not.toBeNull();
      const rawManageToken = manageLinkMatch![1]!;
      const manageRes = await manageGet(
        new NextRequest(`http://localhost:3000/api/manage/${rawManageToken}`, {
          headers: { "x-forwarded-for": "198.51.100.71" },
        }),
        { params: Promise.resolve({ token: rawManageToken }) },
      );
      expect(manageRes.status).toBe(200);
      expect(manageRes.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(manageRes.headers.get("Cache-Control")).toBe("no-store");

      // 2. Organizer moves Shift 1 time -> shift_changed email with SAME UID & SEQUENCE:1.
      const jar = await signInUserViaMagicLink(organizerEmail);
      const s1NewStart = new Date(Date.now() + 24 * 3600_000).toISOString();
      const s1NewEnd = new Date(Date.now() + 26 * 3600_000).toISOString();
      const editRes = await shiftPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${shift1Id}`, {
          method: "PATCH",
          jar,
          json: { starts_at: s1NewStart, ends_at: s1NewEnd },
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: shift1Id }) },
      );
      expect(editRes.status).toBe(200);
      expect(sentEmails).toHaveLength(2);
      const icsShift1V1 = Buffer.from(sentEmails[1]!.attachments![0]!.content, "base64").toString("utf8");
      expect(icsShift1V1).toContain(`UID:${shift1Id}@`);
      expect(icsShift1V1).toContain("SEQUENCE:1\r\n");
      expect(icsShift1V1).toContain("METHOD:REQUEST\r\n");

      // 3. Organizer cancels Shift 1 -> shift_cancelled email with SAME UID, SEQUENCE:2, METHOD:CANCEL.
      const cancelRes = await cancelShiftPost(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${shift1Id}/cancel`, {
          method: "POST",
          jar,
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: shift1Id }) },
      );
      expect(cancelRes.status).toBe(200);
      expect(sentEmails).toHaveLength(3);
      const icsShift1V2 = Buffer.from(sentEmails[2]!.attachments![0]!.content, "base64").toString("utf8");
      expect(icsShift1V2).toContain(`UID:${shift1Id}@`);
      expect(icsShift1V2).toContain("SEQUENCE:2\r\n");
      expect(icsShift1V2).toContain("METHOD:CANCEL\r\n");

      // 4. Volunteer POST-unsubscribes -> blocks 24h reminders on Shift 2, while transactional shift edit STILL sends!
      const { data: person } = await admin
        .from("people")
        .select("id, unsubscribe_key_version")
        .eq("org_id", orgId)
        .eq("email", volunteerEmail)
        .single();
      const secrets = JSON.parse(process.env.TOKEN_SECRETS_JSON!) as Record<string, string>;
      const rawUnsub = deriveRawToken({
        purpose: "unsubscribe",
        keyVersion: person!.unsubscribe_key_version,
        rowId: person!.id,
        secrets,
      });

      const unsubRes = await unsubscribePost(
        new NextRequest(`http://localhost:3000/unsubscribe/${rawUnsub}`, {
          method: "POST",
          headers: { Origin: "https://mail-client.example" },
        }),
        { params: Promise.resolve({ token: rawUnsub }) },
      );
      expect(unsubRes.status).toBe(200);

      // Cancelled Shift 1 & opted-out Shift 2 must NOT claim any reminders.
      const { data: dueAfterOptOut } = await admin.rpc("claim_due_reminders", { p_batch_size: 50 });
      const { data: rsvpRows } = await admin.from("rsvps").select("id").eq("person_id", person!.id);
      const rsvpIdSet = new Set((rsvpRows ?? []).map((r) => r.id));
      expect((dueAfterOptOut ?? []).filter((r) => rsvpIdSet.has(r.rsvp_id))).toHaveLength(0);

      // Transactional shift time edit on Shift 2 STILL sends despite reminders_opt_out = true.
      const s2EditRes = await shiftPatch(
        makeRequest(`/api/orgs/${orgSlug}/events/${eventId}/shifts/${shift2Id}`, {
          method: "PATCH",
          jar,
          json: {
            starts_at: new Date(Date.now() + 23.75 * 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 25.75 * 3600_000).toISOString(),
          },
        }),
        { params: Promise.resolve({ orgSlug, eventId, shiftId: shift2Id }) },
      );
      expect(s2EditRes.status).toBe(200);
      expect(sentEmails).toHaveLength(4);

      // 5. Svix-signed hard bounce webhook suppresses ALL subsequent transactional mail.
      const webhookBody = JSON.stringify({
        type: "email.bounced",
        data: { to: [volunteerEmail], bounce: { type: "Permanent" } },
      });
      const whRes = await webhookPost(
        new NextRequest("http://localhost:3000/api/webhooks/resend", {
          method: "POST",
          headers: buildSvixHeaders(webhookBody, process.env.RESEND_WEBHOOK_SECRET!),
          body: webhookBody,
        }),
      );
      expect(whRes.status).toBe(200);

      await admin.from("email_outbox").insert({
        org_id: orgId,
        person_id: person!.id,
        event_id: eventId,
        kind: "confirm_resend",
        payload: {
          ics_method: "REQUEST",
          manage_token_id: null,
          shift_ids: [shift2Id],
          rsvp_ids: [],
          shifts: [{ shift_id: shift2Id, sequence: 1, starts_at: s2Start, ends_at: s2End }],
        },
      });
      const drainedAfterBounce = await drainOutboxBatch(5);
      expect(drainedAfterBounce.suppressed).toBeGreaterThanOrEqual(1);
      expect(sentEmails).toHaveLength(4); // zero new sends!
    } finally {
      await admin.from("email_suppressions").delete().eq("email", volunteerEmail);
      await admin.from("orgs").delete().eq("id", orgId);
      await admin.auth.admin.deleteUser(organizerUserId);
    }
  });

  it("enforces cross-org API isolation and runtime PII scrubbing in logger.error", async () => {
    const admin = createSupabaseAdminClient();
    const orgASlug = slug("s7orga");
    const orgBSlug = slug("s7orgb");
    const adminAEmail = `s7-admina-${randomUUID()}@example.com`;
    const adminAUserId = (
      await admin.auth.admin.createUser({ email: adminAEmail, email_confirm: true })
    ).data.user!.id;

    const orgAId = (
      await admin.from("orgs").insert({ name: "Org A", slug: orgASlug, timezone: "America/New_York", status: "active" }).select("id").single()
    ).data!.id;
    const orgBId = (
      await admin.from("orgs").insert({ name: "Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" }).select("id").single()
    ).data!.id;

    await admin.from("memberships").insert({ org_id: orgAId, user_id: adminAUserId, role: "admin" });

    try {
      const orgBEventId = (
        await admin
          .from("events")
          .insert({
            org_id: orgBId,
            title: "Org B Private Event",
            event_type: "meeting",
            location_type: "virtual",
            status: "published",
          })
          .select("id")
          .single()
      ).data!.id;

      const orgBPersonId = randomUUID();
      await admin.from("people").insert({
        id: orgBPersonId,
        org_id: orgBId,
        first_name: "Other",
        last_name: "Tenant",
        email: `other-${randomUUID().slice(0, 6)}@example.com`,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: "c".repeat(64),
      });

      const jarA = await signInUserViaMagicLink(adminAEmail);
      await enrollAndVerifyTotp(jarA);

      // Org A admin hitting Org B URL -> 403 forbidden.
      const crossUrlRes = await rosterCsvGet(
        makeRequest(`/api/orgs/${orgBSlug}/events/${orgBEventId}/export.csv`, { jar: jarA }),
        { params: Promise.resolve({ orgSlug: orgBSlug, eventId: orgBEventId }) },
      );
      expect(crossUrlRes.status).toBe(403);

      // Org A admin passing Org B IDs under Org A URL -> 404 not found.
      const crossEventRes = await rosterCsvGet(
        makeRequest(`/api/orgs/${orgASlug}/events/${orgBEventId}/export.csv`, { jar: jarA }),
        { params: Promise.resolve({ orgSlug: orgASlug, eventId: orgBEventId }) },
      );
      expect(crossEventRes.status).toBe(404);

      const crossDelRes = await personDelete(
        makeRequest(`/api/orgs/${orgASlug}/people/${orgBPersonId}`, {
          method: "DELETE",
          jar: jarA,
        }),
        { params: Promise.resolve({ orgSlug: orgASlug, personId: orgBPersonId }) },
      );
      expect(crossDelRes.status).toBe(404);

      // Runtime logger.error PII scrubbing check.
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      logger.error("Delivery failed", {
        err: new Error(
          "Failed for secret@example.com +12025550199 /m/tok_abc123 /unsubscribe/unsub_xyz789",
        ),
        email: "secret@example.com",
        phone: "+12025550199",
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const emitted = String(spy.mock.calls[0]?.[0] ?? "");
      expect(emitted).not.toContain("secret@example.com");
      expect(emitted).not.toContain("+12025550199");
      expect(emitted).not.toContain("tok_abc123");
      expect(emitted).not.toContain("unsub_xyz789");
    } finally {
      await admin.from("orgs").delete().in("id", [orgAId, orgBId]);
      await admin.auth.admin.deleteUser(adminAUserId);
    }
  });
});
