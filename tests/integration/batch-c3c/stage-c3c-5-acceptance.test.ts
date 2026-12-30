import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as adminOrgsGet } from "@/app/api/admin/orgs/route";
import { POST as viewAsEndPost } from "@/app/api/admin/view-as/end/route";
import { POST as viewAsStartPost } from "@/app/api/admin/view-as/start/route";
import { POST as provisionSignupPost } from "@/app/api/auth/provision-signup/route";
import { DELETE as manageDelete } from "@/app/api/manage/[token]/route";
import { POST as callingClaimPost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/claim/route";
import { POST as callingEndPost } from "@/app/api/orgs/[orgSlug]/calling/sessions/[sessionId]/end/route";
import { POST as callingSessionsPost } from "@/app/api/orgs/[orgSlug]/calling/sessions/route";
import { POST as callingResultPost } from "@/app/api/orgs/[orgSlug]/calling/queue-items/[queueItemId]/result/route";
import { GET as workspaceExportGet } from "@/app/api/orgs/[orgSlug]/export/route";
import { POST as lifecyclePost } from "@/app/api/orgs/[orgSlug]/lifecycle/route";
import { POST as clearSamplePost } from "@/app/api/orgs/[orgSlug]/sample-data/clear/route";
import { POST as signupPost } from "@/app/api/public/signup/route";
import { validateOperatorViewSession } from "@/lib/auth/operator-view";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import { resolveSubdomainRoute } from "@/lib/security/subdomain";
import { hashSignupEmail } from "@/lib/signup/pending-signup";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { makePersonInsert, uniqueSlug } from "../../db/helpers";
import {
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

function mockTurnstile() {
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("challenges.cloudflare.com")) {
        const bodyStr = init?.body ? String(init.body) : "";
        const action = bodyStr.includes("signup") ? "signup" : undefined;
        return new Response(
          JSON.stringify({
            success: true,
            hostname: new URL(getServerEnv().APP_BASE_URL).hostname,
            action,
          }),
          { status: 200 },
        );
      }
      return originalFetch(input, init);
    },
  );
}

describe("Batch C3c-5 End-to-End Acceptance Suite", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdOutboxIds: string[] = [];

  let platUserId = "";
  let platAal1Jar!: CookieJar;
  let platAal2Jar!: CookieJar;
  let outsiderJar!: CookieJar;

  async function createConfirmedUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function createTestOrg(prefix: string, adminUserId: string) {
    const slug = uniqueSlug(prefix);
    const { data: org, error } = await admin
      .from("orgs")
      .insert({
        name: `C3c5 ${prefix}`,
        slug,
        timezone: "America/New_York",
        brand_color: "#5B3E8C",
        status: "active",
      })
      .select("id, slug")
      .single();
    if (error || !org) throw error ?? new Error("createTestOrg failed");
    createdOrgIds.push(org.id);

    await admin.from("org_private_settings").insert({
      org_id: org.id,
      contact_email: `contact-${slug}@example.com`,
    });
    await admin.from("memberships").insert({
      org_id: org.id,
      user_id: adminUserId,
      role: "admin",
    });
    return org;
  }

  beforeAll(async () => {
    const [pa1, pa2, out] = await Promise.all([
      createConfirmedUser("c3c5-pa1"),
      createConfirmedUser("c3c5-pa2"),
      createConfirmedUser("c3c5-out"),
    ]);
    platUserId = pa2.id;
    await admin.from("platform_admins").insert([
      { user_id: pa1.id },
      { user_id: pa2.id },
    ]);

    [platAal1Jar, platAal2Jar, outsiderJar] = await Promise.all([
      signInUserViaMagicLink(pa1.email),
      signInUserViaMagicLink(pa2.email),
      signInUserViaMagicLink(out.email),
    ]);
    await enrollAndVerifyTotp(platAal2Jar);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (createdOutboxIds.length > 0) {
      await admin
        .from("email_quota_reservations")
        .delete()
        .in("outbox_id", createdOutboxIds);
      await admin.from("email_outbox").delete().in("id", createdOutboxIds);
    }
    if (platUserId) {
      await admin
        .from("operator_view_sessions")
        .delete()
        .eq("operator_user_id", platUserId);
    }
    for (const orgId of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", orgId);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid).catch(() => undefined);
    }
  });

  it("Journey 1: verified self-serve signup -> sample data adoption on real RSVP -> clear deletes only untouched sample rows", async () => {
    mockTurnstile();
    const env = getServerEnv();
    const handle = `c3c5j1${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const ownerEmail = `c3c5-j1-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const reqId = `req-${randomUUID()}`;

    const signupRes = await signupPost(
      makeRequest("http://localhost:3000/api/public/signup", {
        method: "POST",
        headers: { "x-vercel-forwarded-for": "10.90.1.1" },
        json: {
          client_request_id: reqId,
          email: ownerEmail,
          org_name: "Journey One Beta",
          slug: handle,
          org_type: "local_race",
          team_size: "2_5",
          seed_sample_data: true,
          turnstile_token: "signup-ok",
        },
      }),
    );
    expect(signupRes.status).toBe(200);
    expect(await signupRes.json()).toEqual({ ok: true });

    const emailHash = hashSignupEmail(ownerEmail, env.RATE_LIMIT_SALT);
    const { data: pending } = await admin
      .from("pending_org_signups")
      .select("id, client_request_id, payload_hash")
      .eq("email_hash", emailHash)
      .eq("client_request_id", reqId)
      .single();
    expect(pending).not.toBeNull();

    // signupPost triggered signInWithOtp (which already creates the auth user in GoTrue);
    // verify email & auto-provision via /auth/confirm, then replay endpoint confirms idempotency.
    const ownerJar = await signInUserViaMagicLink(ownerEmail);
    await enrollAndVerifyTotp(ownerJar);

    const provRes = await provisionSignupPost(
      makeRequest("http://localhost:3000/api/auth/provision-signup", {
        method: "POST",
        jar: ownerJar,
        json: {
          pending_signup_id: pending!.id,
          client_request_id: pending!.client_request_id,
          payload_hash: pending!.payload_hash,
        },
      }),
    );
    expect(provRes.status).toBe(200);
    const prov = (await provRes.json()) as {
      org_id: string;
      slug: string;
      replayed: boolean;
    };
    createdOrgIds.push(prov.org_id);
    const { data: ownerMember } = await admin
      .from("memberships")
      .select("user_id")
      .eq("org_id", prov.org_id)
      .limit(1)
      .single();
    if (ownerMember?.user_id) createdUserIds.push(ownerMember.user_id);
    expect(prov.slug).toBe(handle);
    expect(prov.replayed).toBe(true);

    // Check probationary cap & seeded sample rows.
    const { data: orgRow } = await admin
      .from("orgs")
      .select("broadcast_approved_at, daily_broadcast_cap, has_sample_data")
      .eq("id", prov.org_id)
      .single();
    expect(orgRow?.broadcast_approved_at).toBeNull();
    expect(orgRow?.daily_broadcast_cap).toBe(10);
    expect(orgRow?.has_sample_data).toBe(true);

    const { data: sampleEvents } = await admin
      .from("events")
      .select("id, is_sample")
      .eq("org_id", prov.org_id)
      .order("created_at", { ascending: true });
    expect((sampleEvents ?? []).length).toBeGreaterThanOrEqual(1);
    expect(sampleEvents!.every((e) => e.is_sample)).toBe(true);

    const targetEventId = sampleEvents![0]!.id;
    const { data: targetShift } = await admin
      .from("shifts")
      .select("id")
      .eq("org_id", prov.org_id)
      .eq("event_id", targetEventId)
      .limit(1)
      .single();
    expect(targetShift).not.toBeNull();

    // Real RSVP adopts sample event (trigger flips is_sample = false permanently).
    const realPerson = makePersonInsert(
      prov.org_id,
      `real-${randomUUID().slice(0, 8)}@example.com`,
    );
    await admin.from("people").insert({
      ...realPerson,
      first_name: "Real",
      last_name: "Volunteer",
    });
    await admin.from("rsvps").insert({
      org_id: prov.org_id,
      event_id: targetEventId,
      shift_id: targetShift!.id,
      person_id: realPerson.id,
      status: "confirmed",
    });

    const { data: adoptedEvent } = await admin
      .from("events")
      .select("is_sample")
      .eq("id", targetEventId)
      .single();
    expect(adoptedEvent?.is_sample).toBe(false);

    // Clear sample data deletes only untouched sample rows and preserves adopted event.
    const clearRes = await clearSamplePost(
      makeRequest(`http://localhost:3000/api/orgs/${prov.slug}/sample-data/clear`, {
        method: "POST",
        jar: ownerJar,
      }),
      { params: Promise.resolve({ orgSlug: prov.slug }) },
    );
    expect(clearRes.status).toBe(200);
    const clearJson = (await clearRes.json()) as {
      deleted_events: number;
      deleted_people: number;
      kept_events: number;
      kept_people: number;
    };
    expect(clearJson.deleted_events).toBe(0);
    expect(clearJson.deleted_people).toBeGreaterThanOrEqual(1);

    const { data: remainingTarget } = await admin
      .from("events")
      .select("id")
      .eq("id", targetEventId)
      .maybeSingle();
    expect(remainingTarget?.id).toBe(targetEventId);
  });

  it("Journey 2: enforces probationary 10/day org broadcast cap + transactional reserve, releases quota on pause, and keeps RSVP-cancel working", async () => {
    const adm = await createConfirmedUser("c3c5-j2");
    const org = await createTestOrg("c3c5j2", adm.id);
    const admJar = await signInUserViaMagicLink(adm.email);
    await enrollAndVerifyTotp(admJar);

    // Reserve 10 broadcast emails (hits probationary cap of 10/day).
    const futureDay = "2027-06-15T12:00:00.000Z";
    const orgOutboxIds: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const outId = randomUUID();
      orgOutboxIds.push(outId);
      createdOutboxIds.push(outId);
    }

    for (let i = 0; i < 10; i += 1) {
      const { data: res } = await admin.rpc("reserve_email_quota_for_outbox", {
        p_org_id: org.id,
        p_outbox_id: orgOutboxIds[i]!,
        p_email_class: "broadcast",
        p_now_utc: futureDay,
      });
      expect((res as { allowed: boolean }).allowed).toBe(true);
    }

    // 11th broadcast reservation is denied by probationary org cap.
    const { data: eleventh } = await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: orgOutboxIds[10]!,
      p_email_class: "broadcast",
      p_now_utc: futureDay,
    });
    expect((eleventh as { allowed: boolean; reason?: string }).allowed).toBe(false);

    // Transactional email STILL succeeds despite broadcast cap exhaustion.
    const txOutboxId = randomUUID();
    createdOutboxIds.push(txOutboxId);
    const { data: txRes } = await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: txOutboxId,
      p_email_class: "transactional",
      p_now_utc: futureDay,
    });
    expect((txRes as { allowed: boolean }).allowed).toBe(true);

    // Real queued email_outbox row + matching reservation released when org pauses.
    const { data: ev } = await admin
      .from("events")
      .insert({
        org_id: org.id,
        title: "Pause Barrier Event",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St",
        address_public: true,
        status: "published",
        visibility: "public",
      })
      .select("id")
      .single();
    const startsAt = new Date(Date.now() + 72 * 3600_000).toISOString();
    const endsAt = new Date(Date.now() + 74 * 3600_000).toISOString();
    const { data: shift } = await admin
      .from("shifts")
      .insert({
        org_id: org.id,
        event_id: ev!.id,
        starts_at: startsAt,
        ends_at: endsAt,
        capacity: 10,
        status: "active",
      })
      .select("id")
      .single();
    const person = makePersonInsert(
      org.id,
      `sam-${randomUUID().slice(0, 8)}@example.com`,
    );
    await admin.from("people").insert({
      ...person,
      first_name: "Sam",
      last_name: "Volunteer",
    });
    const { data: rsvp } = await admin
      .from("rsvps")
      .insert({
        org_id: org.id,
        event_id: ev!.id,
        shift_id: shift!.id,
        person_id: person.id,
        status: "confirmed",
      })
      .select("id")
      .single();

    const env = getServerEnv();
    const manageTokenId = randomUUID();
    const manageTok = deriveVersionedToken({
      purpose: "manage",
      keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
      rowId: manageTokenId,
      secrets: env.tokenSecrets,
    });
    await admin.from("event_manage_tokens").insert({
      id: manageTokenId,
      org_id: org.id,
      event_id: ev!.id,
      person_id: person.id,
      token_hash: manageTok.tokenHash,
      key_version: manageTok.keyVersion,
    });

    const queuedOutboxId = randomUUID();
    createdOutboxIds.push(queuedOutboxId);
    const { error: outboxInsErr } = await admin.from("email_outbox").insert({
      id: queuedOutboxId,
      org_id: org.id,
      event_id: ev!.id,
      person_id: person.id,
      kind: "confirm",
      payload: {},
      status: "pending",
      attempt_count: 0,
    });
    expect(outboxInsErr).toBeNull();
    await admin.rpc("reserve_email_quota_for_outbox", {
      p_org_id: org.id,
      p_outbox_id: queuedOutboxId,
      p_email_class: "transactional",
      p_now_utc: new Date().toISOString(),
    });

    // Pause workspace via lifecycle API.
    const pauseRes = await lifecyclePost(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/lifecycle`, {
        method: "POST",
        jar: admJar,
        json: { target_state: "paused" },
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(pauseRes.status).toBe(200);

    // Queued never-attempted outbox row canceled AND reservation released.
    const { data: resAfter } = await admin
      .from("email_quota_reservations")
      .select("status")
      .eq("outbox_id", queuedOutboxId)
      .single();
    expect(resAfter?.status).toBe("released");

    // RSVP-cancel link STILL works while workspace is paused!
    const cancelRes = await manageDelete(
      makeRequest(`http://localhost:3000/api/manage/${manageTok.rawToken}`, {
        method: "DELETE",
        json: { shift_id: shift!.id },
      }),
      { params: Promise.resolve({ token: manageTok.rawToken }) },
    );
    expect(cancelRes.status).toBe(200);

    const { data: rsvpAfter } = await admin
      .from("rsvps")
      .select("status")
      .eq("id", rsvp!.id)
      .single();
    expect(rsvpAfter?.status).toBe("cancelled");
  });

  it("Journey 3: enforces subdomain tenant isolation, uniform 404 stealth /admin, and read-only View As blocking mutations & exports", async () => {
    const adm = await createConfirmedUser("c3c5-j3");
    const org = await createTestOrg("c3c5j3", adm.id);

    // Subdomain rewrite + cross-tenant API rejection.
    expect(
      resolveSubdomainRoute("acme.taro.org", "/api/public/other/rsvp", "", "https://taro.org"),
    ).toEqual({ kind: "not_found" });
    expect(
      resolveSubdomainRoute("acme.taro.org", "/api/public/acme/rsvp", "", "https://taro.org"),
    ).toEqual({ kind: "passthrough_public_api", slug: "acme" });
    expect(
      resolveSubdomainRoute("acme.taro.org", "/", "", "https://taro.org"),
    ).toEqual({ kind: "rewrite", pathname: "/acme", slug: "acme" });

    // Uniform plain 404 for unauthenticated & non-admin; 403 for aal1 platform admin.
    const unauthRes = await adminOrgsGet(
      makeRequest("http://localhost:3000/api/admin/orgs"),
    );
    const nonAdminRes = await adminOrgsGet(
      makeRequest("http://localhost:3000/api/admin/orgs", { jar: outsiderJar }),
    );
    expect(unauthRes.status).toBe(404);
    expect(nonAdminRes.status).toBe(404);
    expect(await unauthRes.text()).toBe(await nonAdminRes.text());

    const aal1Res = await adminOrgsGet(
      makeRequest("http://localhost:3000/api/admin/orgs", { jar: platAal1Jar }),
    );
    expect(aal1Res.status).toBe(403);

    // Start View As session and verify mutation + export are blocked (403).
    const startRes = await viewAsStartPost(
      makeRequest("http://localhost:3000/api/admin/view-as/start", {
        method: "POST",
        jar: platAal2Jar,
        json: { target_org_id: org.id, reason: "Stage C3c-5 acceptance verification" },
      }),
    );
    expect(startRes.status).toBe(201);
    const startJson = (await startRes.json()) as {
      session: { id: string };
    };

    const endCallBlocked = await callingEndPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${org.slug}/calling/sessions/${randomUUID()}/end`,
        {
          method: "POST",
          jar: platAal2Jar,
          json: { status: "completed" },
        },
      ),
      { params: Promise.resolve({ orgSlug: org.slug, sessionId: randomUUID() }) },
    );
    expect(endCallBlocked.status).toBe(403);

    const exportBlocked = await workspaceExportGet(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/export`, {
        jar: platAal2Jar,
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(exportBlocked.status).toBe(403);

    // Expire in DB -> validateOperatorViewSession fails closed.
    await admin
      .from("operator_view_sessions")
      .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
      .eq("id", startJson.session.id);

    const expiredCheck = await validateOperatorViewSession({
      operatorUserId: platUserId,
      operatorAal: "aal2",
      targetOrgId: org.id,
      isMutation: true,
    });
    expect(expiredCheck).toEqual({ ok: true, activeSession: null });

    // Clean up session cleanly.
    await viewAsEndPost(
      makeRequest("http://localhost:3000/api/admin/view-as/end", {
        method: "POST",
        jar: platAal2Jar,
        json: { session_id: startJson.session.id },
      }),
    );
  });

  it("Journey 4: one-screen calling session create/claim/result/end recap + full export (no secrets) + typed-slug soft delete", async () => {
    const adm = await createConfirmedUser("c3c5-j4");
    const org = await createTestOrg("c3c5j4", adm.id);
    const admJar = await signInUserViaMagicLink(adm.email);
    await enrollAndVerifyTotp(admJar);

    // Seed callable supporter + saved segment.
    const person = makePersonInsert(
      org.id,
      `taylor-${randomUUID().slice(0, 8)}@example.com`,
    );
    await admin.from("people").insert({
      ...person,
      first_name: "Taylor",
      last_name: "Dialer",
      phone: "+12025550188",
    });

    const { data: segment, error: segErr } = await admin
      .from("saved_segments")
      .insert({
        org_id: org.id,
        name: "Callable Volunteers",
        filter_spec: {},
        requires_financial_access: false,
      })
      .select("id")
      .single();
    expect(segErr).toBeNull();

    // One-screen create with client_request_id + enqueue_on_create.
    const clientReqId = `call-req-${randomUUID()}`;
    const createRes = await callingSessionsPost(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/calling/sessions`, {
        method: "POST",
        jar: admJar,
        json: {
          session_type: "volunteer_recruitment",
          title: "C3c-5 One-Screen Session",
          source_segment_id: segment!.id,
          client_request_id: clientReqId,
          enqueue_on_create: true,
          max_queue_size: 100,
          person_ids: [person.id],
        },
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      session: { id?: string; session_id?: string };
      enqueued_count: number;
    };
    const createdSessionId = created.session.session_id ?? created.session.id!;
    expect(createdSessionId).toBeTruthy();
    expect(created.enqueued_count).toBe(1);

    // Claim + record call result.
    const claimRes = await callingClaimPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${org.slug}/calling/sessions/${createdSessionId}/claim`,
        { method: "POST", jar: admJar },
      ),
      { params: Promise.resolve({ orgSlug: org.slug, sessionId: createdSessionId }) },
    );
    expect(claimRes.status).toBe(200);
    const claimJson = (await claimRes.json()) as {
      item: { id: string } | null;
    };
    expect(claimJson.item?.id).toBeTruthy();

    const resultRes = await callingResultPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${org.slug}/calling/queue-items/${claimJson.item!.id}/result`,
        {
          method: "POST",
          jar: admJar,
          json: {
            idempotency_key: randomUUID(),
            disposition: "answered_positive",
            notes: "Excited to volunteer Saturday",
          },
        },
      ),
      {
        params: Promise.resolve({
          orgSlug: org.slug,
          queueItemId: claimJson.item!.id,
        }),
      },
    );
    expect(resultRes.status).toBe(200);

    // End session + confirm idempotent completed repeat.
    const end1 = await callingEndPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${org.slug}/calling/sessions/${createdSessionId}/end`,
        {
          method: "POST",
          jar: admJar,
          json: { status: "completed" },
        },
      ),
      { params: Promise.resolve({ orgSlug: org.slug, sessionId: createdSessionId }) },
    );
    expect(end1.status).toBe(200);
    const recap1 = ((await end1.json()) as { recap: { status: string; total_calls: number } }).recap;
    expect(recap1.status).toBe("completed");
    expect(recap1.total_calls).toBe(1);

    const end2 = await callingEndPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${org.slug}/calling/sessions/${createdSessionId}/end`,
        {
          method: "POST",
          jar: admJar,
          json: { status: "completed" },
        },
      ),
      { params: Promise.resolve({ orgSlug: org.slug, sessionId: createdSessionId }) },
    );
    expect(end2.status).toBe(200);

    // Full workspace snapshot export (manifest + zero secrets).
    const exportRes = await workspaceExportGet(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/export`, {
        jar: admJar,
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      manifest: { tables: Record<string, number>; excluded_tables: string[] };
      data: Record<string, unknown[]>;
    };
    const dataText = JSON.stringify(exported.data);
    expect(exported.manifest.excluded_tables).toContain("event_manage_tokens");
    expect(dataText).not.toContain("token_hash");
    expect(dataText).not.toContain("unsubscribe_token_hash");
    expect(exported.manifest.tables.people).toBe(1);

    // Typed-slug soft delete (wrong slug rejected, exact slug succeeds).
    const wrongSlugRes = await lifecyclePost(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/lifecycle`, {
        method: "POST",
        jar: admJar,
        json: { target_state: "deleted", typed_slug: "wrong-slug" },
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(wrongSlugRes.status).toBe(400);

    const delRes = await lifecyclePost(
      makeRequest(`http://localhost:3000/api/orgs/${org.slug}/lifecycle`, {
        method: "POST",
        jar: admJar,
        json: { target_state: "deleted", typed_slug: org.slug },
      }),
      { params: Promise.resolve({ orgSlug: org.slug }) },
    );
    expect(delRes.status).toBe(200);
    const { data: deletedOrg } = await admin
      .from("orgs")
      .select("status, deleted_at, purge_after")
      .eq("id", org.id)
      .single();
    expect(deletedOrg?.status).toBe("deleted");
    expect(deletedOrg?.deleted_at).not.toBeNull();
    expect(deletedOrg?.purge_after).not.toBeNull();
  });
});
