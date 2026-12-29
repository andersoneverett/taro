import { createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as broadcastCancelPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/cancel/route";
import { GET as broadcastEstimateGet } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/estimate/route";
import { POST as broadcastSendPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/send/route";
import { POST as broadcastTestSendPost } from "@/app/api/orgs/[orgSlug]/broadcasts/[broadcastId]/test-send/route";
import { POST as broadcastsPost } from "@/app/api/orgs/[orgSlug]/broadcasts/route";
import {
  GET as meGet,
  PATCH as mePatch,
} from "@/app/api/orgs/[orgSlug]/me/route";
import { POST as meCancelPost } from "@/app/api/orgs/[orgSlug]/me/rsvps/[rsvpId]/cancel/route";
import { POST as meReschedulePost } from "@/app/api/orgs/[orgSlug]/me/rsvps/[rsvpId]/reschedule/route";
import { GET as duplicatesGet } from "@/app/api/orgs/[orgSlug]/people/duplicates/route";
import { POST as importPreviewPost } from "@/app/api/orgs/[orgSlug]/people/import/preview/route";
import { POST as importPost } from "@/app/api/orgs/[orgSlug]/people/import/route";
import { POST as mergePost } from "@/app/api/orgs/[orgSlug]/people/merge/route";
import { POST as resendWebhookPost } from "@/app/api/webhooks/resend/route";
import { POST as unsubscribePost } from "@/app/unsubscribe/[token]/route";
import { processBroadcastSends } from "@/lib/email/broadcast";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveRawToken, deriveVersionedToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  APP_ORIGIN,
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function unsubToken(personId: string) {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  });
}

function manageToken(tokenId: string) {
  return deriveVersionedToken({
    purpose: "manage",
    rowId: tokenId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  });
}

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

function signResendWebhook(rawBody: string, secret: string): Record<string, string> {
  const base64Part = secret.startsWith("whsec_")
    ? secret.slice("whsec_".length)
    : secret;
  const key = Buffer.from(base64Part, "base64");
  const svixId = `msg_${randomUUID().replace(/-/g, "")}`;
  const svixTimestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "content-type": "application/json",
    "svix-id": svixId,
    "svix-timestamp": svixTimestamp,
    "svix-signature": `v1,${sig}`,
  };
}

function makeMultipartRequest(
  urlPath: string,
  jar: CookieJar,
  formData: FormData,
): NextRequest {
  const headers = new Headers();
  if (jar.hasCookies()) {
    headers.set("cookie", jar.toHeader());
  }
  return new NextRequest(new URL(urlPath, APP_ORIGIN), {
    method: "POST",
    headers,
    body: formData,
  });
}

describe("Batch C3a Stage C3a-5: End-to-End Acceptance Suite", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSuppressedEmails: string[] = [];
  const realFetch = globalThis.fetch;
  const prevFromAddress = process.env.EMAIL_FROM_ADDRESS;

  let impOrgId = "";
  let impOrgSlug = "";
  let opsOrgId = "";
  let opsOrgSlug = "";

  let adminUser!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; personId: string; jar: CookieJar };

  async function createUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    referralCode?: string | null;
    doNotCall?: boolean;
    doNotContact?: boolean;
    wardPrecinct?: string | null;
  }) {
    const id = randomUUID();
    const dnc = params.doNotContact ?? false;
    const dncCall = params.doNotCall ?? false;
    const email = (
      params.email ??
      `${params.firstName.toLowerCase().replace(/[^a-z0-9]/g, "")}-${randomUUID().slice(0, 8)}@example.com`
    ).toLowerCase();
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email,
      phone: params.phone === undefined ? null : params.phone,
      referral_code: params.referralCode ?? null,
      ward_precinct: params.wardPrecinct ?? null,
      notes: "",
      do_not_contact: dnc,
      do_not_contact_at: dnc ? new Date().toISOString() : null,
      do_not_call: dncCall,
      do_not_call_at: dncCall ? new Date().toISOString() : null,
      reminders_opt_out: false,
      broadcast_opt_out: false,
      broadcast_opt_out_at: null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubToken(id).tokenHash,
    });
    if (error) throw error;
    return { id, email };
  }

  function mockResendFetch(
    handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
  ) {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.resend.com")) {
        return Promise.resolve(handler(url, init));
      }
      return realFetch(input as RequestInfo | URL, init);
    });
  }

  beforeAll(async () => {
    process.env.EMAIL_FROM_ADDRESS = "Taro Acceptance <updates@tarocampaign.org>";
    impOrgSlug = `c3a5-imp-${randomUUID().slice(0, 8)}`;
    opsOrgSlug = `c3a5-ops-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        {
          name: "C3a5 Import Org",
          slug: impOrgSlug,
          timezone: "America/New_York",
          brand_color: "#5B3E8C",
          status: "active",
        },
        {
          name: "C3a5 Ops Org",
          slug: opsOrgSlug,
          timezone: "America/New_York",
          brand_color: "#2E6F5E",
          status: "active",
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    impOrgId = orgs.find((o) => o.slug === impOrgSlug)!.id;
    opsOrgId = orgs.find((o) => o.slug === opsOrgSlug)!.id;
    createdOrgIds.push(impOrgId, opsOrgId);

    await admin.from("org_private_settings").insert({
      org_id: opsOrgId,
      contact_email: "ops@c3a5.org",
      paid_for_by: "Paid for by C3a5 Ops Org",
      mailing_address: "500 Civic Plaza, Boston MA",
    });

    const [aU, sU] = await Promise.all([
      createUser("c3a5-adm"),
      createUser("c3a5-sup"),
    ]);

    await admin.from("memberships").insert([
      { org_id: impOrgId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: opsOrgId, user_id: aU.id, role: "admin", can_call_time: false },
    ]);

    const suppPerson = await insertPerson({
      orgId: opsOrgId,
      firstName: "Portal",
      lastName: "Supporter",
      email: sU.email,
      phone: "+12025550142",
    });
    await admin.from("person_accounts").insert({
      org_id: opsOrgId,
      person_id: suppPerson.id,
      user_id: sU.id,
    });

    const [aJar, sJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(sU.email),
    ]);
    await enrollAndVerifyTotp(aJar);

    adminUser = { ...aU, jar: aJar };
    supporterUser = { ...sU, personId: suppPerson.id, jar: sJar };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (prevFromAddress === undefined) {
      delete process.env.EMAIL_FROM_ADDRESS;
    } else {
      process.env.EMAIL_FROM_ADDRESS = prevFromAddress;
    }
    if (createdSuppressedEmails.length > 0) {
      await admin
        .from("email_suppressions")
        .delete()
        .in("email", createdSuppressedEmails);
    }
    if (createdOrgIds.length > 0) {
      await admin.from("orgs").delete().in("id", createdOrgIds);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  it(
    "Journey 1: 2,000-row CSV import with savepoint isolation, one-way opt-out, idempotent replay, and PII-free audit",
    { timeout: 30_000 },
    async () => {
      const ctx = { params: Promise.resolve({ orgSlug: impOrgSlug }) };
      const existing = await insertPerson({
        orgId: impOrgId,
        firstName: "Original",
        lastName: "Supporter",
      });
      const secretBadEmail = "SECRET_BAD_EMAIL_CELL_C3A5";

      const lines: string[] = [
        "email,first_name,last_name,phone,skills,do_not_contact",
      ];
      for (let i = 0; i < 2000; i += 1) {
        if (i === 0) {
          lines.push(`${existing.email},ShouldSkip,Name,(202) 555-0100,canvass,yes`);
        } else if (i === 1234) {
          lines.push(`${secretBadEmail},Bad,Row,,,`);
        } else {
          lines.push(`bulk${i}@example.com,Bulk,User${i},(202) 555-0199,canvass;phonebank,`);
        }
      }
      const csv = `${lines.join("\r\n")}\r\n`;

      // Advisory preview
      const previewForm = new FormData();
      previewForm.append("file", new File([csv], "accept-2k.csv", { type: "text/csv" }));
      previewForm.append("conflict_mode", "skip_existing");
      const previewRes = await importPreviewPost(
        makeMultipartRequest(`/api/orgs/${impOrgSlug}/people/import/preview`, adminUser.jar, previewForm),
        ctx,
      );
      expect(previewRes.status).toBe(200);
      const previewData = await previewRes.json();
      expect(previewData.total_rows).toBe(2000);
      expect(previewData.would_create_count).toBe(1998);
      expect(previewData.would_skip_count).toBe(1);
      expect(previewData.opt_out_updates_count).toBe(1);
      expect(previewData.error_count).toBe(1);
      expect(previewData.row_errors).toEqual([
        { row: 1235, field: "email", code: "invalid_email" },
      ]);
      expect(JSON.stringify(previewData.row_errors)).not.toContain(secretBadEmail);

      // Commit with idempotency_key
      const idempotencyKey = `c3a5-2k-${randomUUID()}`;
      const makeCommitForm = () => {
        const f = new FormData();
        f.append("file", new File([csv], "accept-2k.csv", { type: "text/csv" }));
        f.append("conflict_mode", "skip_existing");
        f.append("idempotency_key", idempotencyKey);
        f.append("default_source_code", "accept_csv");
        return f;
      };

      const commitRes = await importPost(
        makeMultipartRequest(`/api/orgs/${impOrgSlug}/people/import`, adminUser.jar, makeCommitForm()),
        ctx,
      );
      expect(commitRes.status).toBe(200);
      const commitData = await commitRes.json();
      expect(commitData.import.created_count).toBe(1998);
      expect(commitData.import.skipped_count).toBe(1);
      expect(commitData.import.error_count).toBe(1);
      expect(commitData.import.row_errors).toEqual(previewData.row_errors);

      // Idempotent replay
      const replayRes = await importPost(
        makeMultipartRequest(`/api/orgs/${impOrgSlug}/people/import`, adminUser.jar, makeCommitForm()),
        ctx,
      );
      expect(replayRes.status).toBe(200);
      expect((await replayRes.json()).import.id).toBe(commitData.import.id);

      // One-way opt-out applied in skip_existing without overwriting profile
      const { data: existAfter } = await admin
        .from("people")
        .select("first_name, do_not_contact, do_not_contact_at")
        .eq("id", existing.id)
        .single();
      expect(existAfter!.first_name).toBe("Original");
      expect(existAfter!.do_not_contact).toBe(true);
      expect(existAfter!.do_not_contact_at).not.toBeNull();

      // Newly created person has Node-derived HMAC unsubscribe_token_hash
      const { data: sampleNew } = await admin
        .from("people")
        .select("id, unsubscribe_token_hash, source_code")
        .eq("org_id", impOrgId)
        .eq("email", "bulk1@example.com")
        .single();
      expect(sampleNew!.source_code).toBe("accept_csv");
      expect(sampleNew!.unsubscribe_token_hash).toBe(unsubToken(sampleNew!.id).tokenHash);

      // Exactly one PII-free audit_log entry
      const { data: audits } = await admin
        .from("audit_log")
        .select("action, metadata")
        .eq("org_id", impOrgId)
        .eq("action", "people.imported");
      expect(audits).toHaveLength(1);
      const auditStr = JSON.stringify(audits![0]!.metadata);
      expect(auditStr).not.toContain("accept-2k.csv");
      expect(auditStr).not.toContain("bulk1@example.com");
      expect(auditStr).not.toContain(secretBadEmail);
    },
  );

  it("Journey 2: Duplicate detection -> atomic merge -> secondary unsubscribe & referral alias continuity", async () => {
    const ctx = { params: Promise.resolve({ orgSlug: opsOrgSlug }) };
    const sharedPhone = "+12025550999";

    const pri = await insertPerson({
      orgId: opsOrgId,
      firstName: "Elena",
      lastName: "Rostova",
      phone: sharedPhone,
      referralCode: "elenapri1",
    });
    const sec = await insertPerson({
      orgId: opsOrgId,
      firstName: "E.",
      lastName: "Rostova",
      phone: sharedPhone,
      referralCode: "elenasec2",
      doNotCall: true,
    });

    const { data: tag } = await admin
      .from("supporter_tags")
      .insert({ org_id: opsOrgId, name: "AcceptTag", slug: "accept-tag", color: "#5B3E8C" })
      .select("id")
      .single();

    await Promise.all([
      admin.from("person_tags").insert({ org_id: opsOrgId, person_id: sec.id, tag_id: tag!.id }),
      admin.from("person_external_ids").insert([
        { org_id: opsOrgId, person_id: pri.id, system: "van", external_id: "VAN-PRI-ACC" },
        { org_id: opsOrgId, person_id: sec.id, system: "van", external_id: "VAN-SEC-ACC" },
      ]),
      admin.from("supporter_activities").insert({
        org_id: opsOrgId,
        person_id: sec.id,
        activity_type: "yard_sign",
        status: "completed",
        occurred_on: "2026-12-01",
        title: "Yard sign delivered",
        notes: "",
        visibility: "staff_only",
      }),
    ]);

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: opsOrgId,
        title: "Alias Referral Event",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        address_public: true,
        visibility: "public",
        status: "published",
      })
      .select("id")
      .single();
    const { data: sh } = await admin
      .from("shifts")
      .insert({
        org_id: opsOrgId,
        event_id: ev!.id,
        starts_at: futureIso(48),
        ends_at: futureIso(50),
        status: "active",
      })
      .select("id")
      .single();
    await admin.from("rsvps").insert({
      org_id: opsOrgId,
      event_id: ev!.id,
      shift_id: sh!.id,
      person_id: sec.id,
      status: "confirmed",
    });

    // 1. Detect duplicate pair
    const dupRes = await duplicatesGet(
      makeRequest(`/api/orgs/${opsOrgSlug}/people/duplicates`, { jar: adminUser.jar }),
      ctx,
    );
    expect(dupRes.status).toBe(200);
    const pairs = (await dupRes.json()).pairs as Array<{
      match_reason: string;
      person_a: { id: string };
      person_b: { id: string };
    }>;
    expect(
      pairs.some(
        (p) =>
          p.match_reason === "exact_phone" &&
          [p.person_a.id, p.person_b.id].includes(pri.id) &&
          [p.person_a.id, p.person_b.id].includes(sec.id),
      ),
    ).toBe(true);

    // 2. Atomic merge adopting secondary's first_name and VAN ID
    const mergeRes = await mergePost(
      makeRequest(`/api/orgs/${opsOrgSlug}/people/merge`, {
        method: "POST",
        jar: adminUser.jar,
        json: {
          primary_person_id: pri.id,
          secondary_person_id: sec.id,
          field_overrides: {
            first_name: "secondary",
            external_ids: { van: "secondary" },
          },
        },
      }),
      ctx,
    );
    expect(mergeRes.status).toBe(200);

    const { data: priAfter } = await admin
      .from("people")
      .select("first_name, do_not_call, do_not_call_at")
      .eq("id", pri.id)
      .single();
    expect(priAfter!.first_name).toBe("E.");
    expect(priAfter!.do_not_call).toBe(true);
    expect(priAfter!.do_not_call_at).not.toBeNull();

    const { data: movedVan } = await admin
      .from("person_external_ids")
      .select("external_id")
      .eq("org_id", opsOrgId)
      .eq("person_id", pri.id)
      .eq("system", "van")
      .single();
    expect(movedVan!.external_id).toBe("VAN-SEC-ACC");

    // 3. Click secondary's old unsubscribe link -> opts out surviving primary from broadcasts only
    const secRawUnsub = deriveRawToken({
      purpose: "unsubscribe",
      keyVersion: 1,
      rowId: sec.id,
      secrets: TEST_TOKEN_SECRETS,
    });
    const unsubRes = await unsubscribePost(
      new NextRequest(new URL(`/unsubscribe/${secRawUnsub}?scope=broadcast`, APP_ORIGIN), {
        method: "POST",
        headers: { accept: "application/json" },
      }),
      { params: Promise.resolve({ token: secRawUnsub }) },
    );
    expect(unsubRes.status).toBe(200);

    const { data: priAfterUnsub } = await admin
      .from("people")
      .select("broadcast_opt_out, broadcast_opt_out_at, reminders_opt_out")
      .eq("id", pri.id)
      .single();
    expect(priAfterUnsub!.broadcast_opt_out).toBe(true);
    expect(priAfterUnsub!.broadcast_opt_out_at).not.toBeNull();
    expect(priAfterUnsub!.reminders_opt_out).toBe(false);

    // 4. Secondary's old referral_code attributes new RSVP to surviving primary via person_referral_aliases
    const newPersonId = randomUUID();
    const newManageId = randomUUID();
    const { data: rsvpRes, error: rsvpErr } = await admin.rpc("create_or_update_rsvp", {
      p_org_id: opsOrgId,
      p_event_id: ev!.id,
      p_person_id: newPersonId,
      p_unsub_hash: unsubToken(newPersonId).tokenHash,
      p_unsub_key_ver: 1,
      p_manage_token_id: newManageId,
      p_manage_hash: manageToken(newManageId).tokenHash,
      p_manage_key_ver: 1,
      p_person_input: {
        first_name: "Referred",
        last_name: "Friend",
        email: `friend-${randomUUID().slice(0, 6)}@example.com`,
        referral_code: "elenasec2",
      },
      p_shift_ids: [sh!.id],
    });
    expect(rsvpErr).toBeNull();
    expect(rsvpRes![0]!.outcome).toBe("ok");

    const { data: friendRow } = await admin
      .from("people")
      .select("referrer_person_id")
      .eq("id", newPersonId)
      .single();
    expect(friendRow!.referrer_person_id).toBe(pri.id);
  });

  it("Journey 3: Broadcast lifecycle + cancel-during-failure race + idempotent Resend webhook attribution", async () => {
    const pDeliver = await insertPerson({
      orgId: opsOrgId,
      firstName: "Del",
      lastName: "Iver",
      wardPrecinct: "W1-ACCEPT",
    });
    const pFail = await insertPerson({
      orgId: opsOrgId,
      firstName: "Fail",
      lastName: "Cancel",
      wardPrecinct: "W1-ACCEPT",
    });

    const { data: seg } = await admin.rpc("create_saved_segment", {
      p_org_id: opsOrgId,
      p_actor_user_id: adminUser.id,
      p_actor_aal: "aal2",
      p_name: `AcceptSeg ${randomUUID().slice(0, 6)}`,
      p_description: "",
      p_filter_spec: { ward_precinct: "W1-ACCEPT" },
    });

    const createRes = await broadcastsPost(
      makeRequest(`/api/orgs/${opsOrgSlug}/broadcasts`, {
        method: "POST",
        jar: adminUser.jar,
        json: {
          title: "Acceptance Broadcast",
          subject: "Final Push",
          body_markdown: "Join **our push**!",
          audience_type: "segment",
          segment_id: seg!.id,
        },
      }),
      { params: Promise.resolve({ orgSlug: opsOrgSlug }) },
    );
    expect(createRes.status).toBe(201);
    const draft = (await createRes.json()).broadcast as { id: string; updated_at: string };
    const bcCtx = { params: Promise.resolve({ orgSlug: opsOrgSlug, broadcastId: draft.id }) };

    // Estimate returns eligible_count = 2 + canonical segment_hash
    const estRes = await broadcastEstimateGet(
      makeRequest(`/api/orgs/${opsOrgSlug}/broadcasts/${draft.id}/estimate`, { jar: adminUser.jar }),
      bcCtx,
    );
    expect(estRes.status).toBe(200);
    const est = (await estRes.json()) as { eligible_count: number; segment_hash: string };
    expect(est.eligible_count).toBe(2);
    expect(est.segment_hash).toMatch(/^[0-9a-f]{64}$/);

    // Self-only test-send
    const testRecipients: string[] = [];
    mockResendFetch((_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { to: string };
      testRecipients.push(body.to);
      return new Response(JSON.stringify({ id: "re_test_acc" }), { status: 200 });
    });
    const testRes = await broadcastTestSendPost(
      makeRequest(`/api/orgs/${opsOrgSlug}/broadcasts/${draft.id}/test-send`, {
        method: "POST",
        jar: adminUser.jar,
      }),
      bcCtx,
    );
    expect(testRes.status).toBe(200);
    expect(testRecipients).toEqual([adminUser.email]);

    // Queue broadcast
    const sendRes = await broadcastSendPost(
      makeRequest(`/api/orgs/${opsOrgSlug}/broadcasts/${draft.id}/send`, {
        method: "POST",
        jar: adminUser.jar,
        json: {
          expected_updated_at: draft.updated_at,
          expected_segment_hash: est.segment_hash,
        },
      }),
      bcCtx,
    );
    expect(sendRes.status).toBe(200);
    expect((await sendRes.json()).broadcast.recipient_snapshot_count).toBe(2);

    // Drain #1: pDeliver succeeds, pFail hits transient 500 -> rescheduled pending
    const msgId = `re_accept_${randomUUID()}`;
    const drainCalls: string[] = [];
    mockResendFetch((_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { to: string };
      drainCalls.push(body.to);
      if (body.to === pFail.email) {
        return new Response("upstream error", { status: 500 });
      }
      return new Response(JSON.stringify({ id: msgId }), { status: 200 });
    });

    const summary1 = await processBroadcastSends({ throttleMs: 0 });
    expect(summary1.sent).toBe(1);
    expect(summary1.deferred).toBe(1);

    // Cancel mid-drain
    const cancelRes = await broadcastCancelPost(
      makeRequest(`/api/orgs/${opsOrgSlug}/broadcasts/${draft.id}/cancel`, {
        method: "POST",
        jar: adminUser.jar,
      }),
      bcCtx,
    );
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).broadcast.status).toBe("cancelled");

    // complete_broadcast_email_if_done MUST NEVER overwrite 'cancelled'
    const { data: doneCheck } = await admin.rpc("complete_broadcast_email_if_done", {
      p_broadcast_id: draft.id,
    });
    expect((doneCheck as { status: string }).status).toBe("cancelled");

    // Second drain sends 0 additional emails
    const summary2 = await processBroadcastSends({ throttleMs: 0 });
    expect(summary2.sent).toBe(0);
    expect(drainCalls.filter((e) => e === pFail.email)).toHaveLength(1);

    // Idempotent signed Resend bounce + complaint webhooks
    const { data: deliveredSend } = await admin
      .from("broadcast_sends")
      .select("id")
      .eq("broadcast_id", draft.id)
      .eq("person_id", pDeliver.id)
      .single();

    const secret = getServerEnv().RESEND_WEBHOOK_SECRET;
    createdSuppressedEmails.push(pDeliver.email);

    const bounceBody = JSON.stringify({
      type: "email.bounced",
      data: { email_id: msgId, to: [pDeliver.email], bounce: { type: "Permanent" } },
    });
    const complaintBody = JSON.stringify({
      type: "email.complained",
      data: {
        email_id: "re_unmatched_early_acc",
        to: [pDeliver.email],
        tags: [{ name: "broadcast_send_id", value: deliveredSend!.id }],
      },
    });
    for (const body of [bounceBody, bounceBody, complaintBody, complaintBody]) {
      const wRes = await resendWebhookPost(
        new NextRequest(new URL("/api/webhooks/resend", APP_ORIGIN), {
          method: "POST",
          headers: signResendWebhook(body, secret),
          body,
        }),
      );
      expect(wRes.status).toBe(200);
    }

    const { data: bcFinal } = await admin
      .from("broadcast_emails")
      .select("status, sent_count, bounced_count, complained_count")
      .eq("id", draft.id)
      .single();
    expect(bcFinal).toEqual({
      status: "cancelled",
      sent_count: 1,
      bounced_count: 1,
      complained_count: 1,
    });

    const { data: pAfter } = await admin
      .from("people")
      .select("bad_email, broadcast_opt_out")
      .eq("id", pDeliver.id)
      .single();
    expect(pAfter).toEqual({ bad_email: true, broadcast_opt_out: true });
  });

  it("Journey 4: /me supporter self-service profile edit, reschedule (ICS REQUEST+CANCEL), and cancel (ICS CANCEL)", async () => {
    const sentEmails: Array<{ to: string; subject: string }> = [];
    mockResendFetch((_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { to: string; subject: string };
      sentEmails.push({ to: body.to, subject: body.subject });
      return new Response(JSON.stringify({ id: `re_me_acc_${randomUUID()}` }), { status: 200 });
    });

    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: opsOrgId,
        title: "Self-Service Journey Event",
        event_type: "phonebank",
        location_type: "in_person",
        address_text: "200 Main St",
        address_public: true,
        visibility: "public",
        status: "published",
      })
      .select("id")
      .single();
    const { data: shifts } = await admin
      .from("shifts")
      .insert([
        { org_id: opsOrgId, event_id: ev!.id, starts_at: futureIso(30), ends_at: futureIso(32), status: "active" },
        { org_id: opsOrgId, event_id: ev!.id, starts_at: futureIso(54), ends_at: futureIso(56), status: "active" },
      ])
      .select("id, starts_at")
      .order("starts_at", { ascending: true });
    const shift1Id = shifts![0]!.id;
    const shift2Id = shifts![1]!.id;

    const { data: rsvp } = await admin
      .from("rsvps")
      .insert({
        org_id: opsOrgId,
        event_id: ev!.id,
        shift_id: shift1Id,
        person_id: supporterUser.personId,
        status: "confirmed",
      })
      .select("id")
      .single();

    // 1. GET /me
    const getRes = await meGet(
      makeRequest(`/api/orgs/${opsOrgSlug}/me`, { jar: supporterUser.jar }),
      { params: Promise.resolve({ orgSlug: opsOrgSlug }) },
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.linked).toBe(true);
    const targetUpcoming = (getBody.upcoming_rsvps as Array<{ id: string; available_shifts: Array<{ id: string }> }>).find(
      (u) => u.id === rsvp!.id,
    );
    expect(targetUpcoming!.available_shifts.map((s) => s.id)).toContain(shift2Id);

    // 2. PATCH /me profile & independent broadcast_opt_out toggle
    const patchRes = await mePatch(
      makeRequest(`/api/orgs/${opsOrgSlug}/me`, {
        method: "PATCH",
        jar: supporterUser.jar,
        json: {
          phone: "(202) 555-0188",
          preferred_language: "Spanish",
          availability: ["weekends"],
          interests: ["phonebanking"],
          broadcast_opt_out: true,
        },
      }),
      { params: Promise.resolve({ orgSlug: opsOrgSlug }) },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()).profile;
    expect(patched.phone).toBe("+12025550188");
    expect(patched.broadcast_opt_out).toBe(true);
    expect(patched.reminders_opt_out).toBe(false);

    // 3. Reschedule shift1 -> shift2
    const switchRes = await meReschedulePost(
      makeRequest(`/api/orgs/${opsOrgSlug}/me/rsvps/${rsvp!.id}/reschedule`, {
        method: "POST",
        jar: supporterUser.jar,
        json: { target_shift_id: shift2Id },
      }),
      { params: Promise.resolve({ orgSlug: opsOrgSlug, rsvpId: rsvp!.id }) },
    );
    expect(switchRes.status).toBe(200);
    const switchBody = (await switchRes.json()) as { new_rsvp_id: string; outbox_id: string };

    const { data: rsvpStates } = await admin
      .from("rsvps")
      .select("id, status, shift_id")
      .in("id", [rsvp!.id, switchBody.new_rsvp_id]);
    expect(rsvpStates!.find((r) => r.id === rsvp!.id)!.status).toBe("cancelled");
    expect(rsvpStates!.find((r) => r.id === switchBody.new_rsvp_id)!.status).toBe("confirmed");

    // 4. Cancel rescheduled RSVP
    const cancelRes = await meCancelPost(
      makeRequest(`/api/orgs/${opsOrgSlug}/me/rsvps/${switchBody.new_rsvp_id}/cancel`, {
        method: "POST",
        jar: supporterUser.jar,
      }),
      { params: Promise.resolve({ orgSlug: opsOrgSlug, rsvpId: switchBody.new_rsvp_id }) },
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { outbox_id: string };

    const { data: outboxRows } = await admin
      .from("email_outbox")
      .select("id, kind")
      .in("id", [switchBody.outbox_id, cancelBody.outbox_id]);
    expect(outboxRows!.find((o) => o.id === switchBody.outbox_id)!.kind).toBe("rsvp_changed");
    expect(outboxRows!.find((o) => o.id === cancelBody.outbox_id)!.kind).toBe("rsvp_cancelled");
    expect(sentEmails.length).toBeGreaterThanOrEqual(2);
  });
});
