import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GET as exportCsvGet } from "@/app/api/orgs/[orgSlug]/field-log/export.csv/route";
import { GET as fieldLogGet } from "@/app/api/orgs/[orgSlug]/field-log/route";
import { GET as winPlanGet } from "@/app/api/orgs/[orgSlug]/win-plan/route";
import { createAnonClient, withPgClient } from "../../db/helpers";
import { makeRequest } from "../stage2/helpers";

describe("Stage A5 Batch A public-view isolation & anonymous denial", () => {
  it("keeps public_orgs, public_events, and public_shifts free of win_plan/field_log columns with security_barrier", async () => {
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

      const colsRes = await pg.query<{
        table_name: string;
        column_name: string;
      }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = ANY($1::text[])
           AND (column_name ILIKE '%win_plan%' OR column_name ILIKE '%field_log%')`,
        [["public_events", "public_orgs", "public_shifts"]],
      );
      expect(colsRes.rows).toEqual([]);
    });
  });

  it("rejects anonymous DB queries and RPC calls for all Batch A tables and functions", async () => {
    const anon = createAnonClient();
    const dummyId = randomUUID();

    expect((await anon.from("win_plan_settings").select("*")).error).not.toBeNull();
    expect((await anon.from("field_log").select("*")).error).not.toBeNull();

    const rpcResults = await Promise.all([
      anon.rpc("get_win_plan_aggregates", {
        p_org_id: dummyId,
        p_actor_user_id: dummyId,
      }),
      anon.rpc("upsert_win_plan_settings", {
        p_org_id: dummyId,
        p_actor_user_id: dummyId,
        p_election_date: "2027-11-02",
        p_campaign_start_date: null as unknown as string,
        p_registered_voters: 50000,
        p_expected_turnout_pct: 0.3,
        p_win_threshold_pct: 0.52,
        p_baseline_support_pct: 0.42,
        p_target_contact_rate: 0.22,
        p_target_support_id_rate: 0.35,
        p_target_contacts_per_shift: 20,
        p_support_id_buffer: 1.15,
      }),
      anon.rpc("create_field_log_entry", {
        p_org_id: dummyId,
        p_actor_user_id: dummyId,
        p_activity_date: "2026-12-20",
        p_activity_type: "canvass",
        p_volunteers_attended: 1,
        p_attempts: 10,
        p_contacts: 2,
        p_support_ids: 1,
        p_notes: "",
        p_event_id: null as unknown as string,
        p_shift_id: null as unknown as string,
        p_idempotency_key: `anon-${dummyId}`,
      }),
      anon.rpc("update_field_log_entry", {
        p_org_id: dummyId,
        p_id: dummyId,
        p_actor_user_id: dummyId,
        p_activity_date: "2026-12-20",
        p_activity_type: "canvass",
        p_volunteers_attended: 1,
        p_attempts: 10,
        p_contacts: 2,
        p_support_ids: 1,
        p_notes: "",
        p_event_id: null as unknown as string,
        p_shift_id: null as unknown as string,
      }),
      anon.rpc("delete_field_log_entry", {
        p_org_id: dummyId,
        p_id: dummyId,
        p_actor_user_id: dummyId,
      }),
    ]);

    for (const res of rpcResults) {
      expect(res.error).not.toBeNull();
    }
  });

  it("returns 401 for unauthenticated HTTP requests to Batch A API routes", async () => {
    const params = { params: Promise.resolve({ orgSlug: "maple-valley-neighbors" }) };

    const [wpRes, flRes, csvRes] = await Promise.all([
      winPlanGet(makeRequest("/api/orgs/maple-valley-neighbors/win-plan"), params),
      fieldLogGet(makeRequest("/api/orgs/maple-valley-neighbors/field-log"), params),
      exportCsvGet(
        makeRequest("/api/orgs/maple-valley-neighbors/field-log/export.csv"),
        params,
      ),
    ]);

    expect(wpRes.status).toBe(401);
    expect(flRes.status).toBe(401);
    expect(csvRes.status).toBe(401);
  });
});
