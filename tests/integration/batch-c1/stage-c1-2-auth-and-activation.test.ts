import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as supporterAccessPost } from "@/app/api/orgs/[orgSlug]/supporter-access/route";
import {
  GET as confirmGet,
  POST as confirmPost,
} from "@/app/auth/confirm/route";
import {
  requireOrgFinancialAccess,
  requireSupporterOrMember,
  resolveAuthState,
} from "@/lib/auth/guards";
import { resetServerEnvCache } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseRouteClient,
} from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  CookieJar,
  MAILPIT_URL,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

const originalFetch = globalThis.fetch;

function mockTurnstileFetch(success: boolean) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("challenges.cloudflare.com/turnstile/v0/siteverify")) {
      return new Response(
        JSON.stringify({
          success,
          "error-codes": success ? [] : ["invalid-input-response"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;
}

async function waitForAnyConfirmLink(params: {
  recipientEmail: string;
  afterIso: string;
  timeoutMs?: number;
}): Promise<{ url: string; tokenHash: string; type: string; redirectTo: string | null }> {
  const target = params.recipientEmail.toLowerCase();
  const deadline = Date.now() + (params.timeoutMs ?? 12_000);
  const afterMs = Date.parse(params.afterIso) - 2000;

  while (Date.now() < deadline) {
    const res = await originalFetch(`${MAILPIT_URL}/api/v1/messages`);
    if (res.ok) {
      const data = (await res.json()) as {
        messages?: Array<{
          ID: string;
          To: Array<{ Address: string }>;
          Created: string;
        }>;
      };
      const matches = (data.messages ?? []).filter(
        (m) =>
          m.To.some((to) => to.Address.toLowerCase() === target) &&
          Date.parse(m.Created) >= afterMs,
      );
      for (const summary of matches) {
        const detailRes = await originalFetch(
          `${MAILPIT_URL}/api/v1/message/${summary.ID}`,
        );
        if (!detailRes.ok) continue;
        const detail = (await detailRes.json()) as { HTML: string; Text: string };
        const body = `${detail.HTML}\n${detail.Text}`.replaceAll("&amp;", "&");
        const match = body.match(/https?:\/\/[^\s"'<>]+\/auth\/confirm\?[^\s"'<>]+/i);
        if (match) {
          const parsed = new URL(match[0]);
          const tokenHash = parsed.searchParams.get("token_hash") ?? "";
          const type = parsed.searchParams.get("type") ?? "";
          const redirectTo = parsed.searchParams.get("redirect_to");
          if (tokenHash && (type === "email" || type === "magiclink")) {
            return { url: match[0], tokenHash, type, redirectTo };
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for confirm email to ${target}`);
}

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

describe("Batch C1 Stage C1-2: Auth Guards, Supporter Access & Post-OTP Linking", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let activeOrgId = "";
  let activeOrgSlug = "";
  let suspendedOrgId = "";
  let suspendedOrgSlug = "";

  let newSupporterEmail = "";
  let newSupporterPersonId = "";
  let linkedSupporterUserId = "";
  let conflictEmail = "";
  let conflictPersonId = "";
  let conflictOwnerUserId = "";
  let conflictAttackerUserId = "";
  let staffOrgUserId = "";
  let staffOrgEmail = "";
  let staffOrgPersonId = "";
  let callTimeUserId = "";
  let callTimeEmail = "";
  let plainOrgUserId = "";
  let plainOrgEmail = "";
  let orgAdminUserId = "";
  let orgAdminEmail = "";
  let outsiderUserId = "";
  let outsiderEmail = "";

  async function createUser(prefix: string, emailOverride?: string) {
    const email = (
      emailOverride ?? `${prefix}-${randomUUID().slice(0, 8)}@example.com`
    ).toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  beforeAll(async () => {
    activeOrgSlug = `c12-act-${randomUUID().slice(0, 8)}`;
    suspendedOrgSlug = `c12-susp-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        {
          name: "C1-2 Active Org",
          slug: activeOrgSlug,
          timezone: "America/New_York",
          status: "active",
        },
        {
          name: "C1-2 Suspended Org",
          slug: suspendedOrgSlug,
          timezone: "America/New_York",
          status: "suspended",
          suspended_at: new Date().toISOString(),
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;
    activeOrgId = orgs.find((o) => o.slug === activeOrgSlug)!.id;
    suspendedOrgId = orgs.find((o) => o.slug === suspendedOrgSlug)!.id;
    createdOrgIds.push(activeOrgId, suspendedOrgId);

    newSupporterEmail = `c12-new-${randomUUID().slice(0, 8)}@example.com`;
    newSupporterPersonId = randomUUID();

    conflictEmail = `c12-conf-${randomUUID().slice(0, 8)}@example.com`;
    conflictPersonId = randomUUID();
    const conflictOwner = await createUser("c12-owner");
    conflictOwnerUserId = conflictOwner.id;
    const conflictAttacker = await createUser("c12-attacker", conflictEmail);
    conflictAttackerUserId = conflictAttacker.id;

    const staffOrg = await createUser("c12-staff");
    staffOrgUserId = staffOrg.id;
    staffOrgEmail = staffOrg.email;
    staffOrgPersonId = randomUUID();

    const callTime = await createUser("c12-ct");
    callTimeUserId = callTime.id;
    callTimeEmail = callTime.email;

    const plainOrg = await createUser("c12-plain");
    plainOrgUserId = plainOrg.id;
    plainOrgEmail = plainOrg.email;

    const orgAdmin = await createUser("c12-admin");
    orgAdminUserId = orgAdmin.id;
    orgAdminEmail = orgAdmin.email;

    const outsider = await createUser("c12-out");
    outsiderUserId = outsider.id;
    outsiderEmail = outsider.email;

    const { error: mErr } = await admin.from("memberships").insert([
      {
        org_id: activeOrgId,
        user_id: staffOrgUserId,
        role: "organizer",
        can_call_time: false,
      },
      {
        org_id: activeOrgId,
        user_id: callTimeUserId,
        role: "organizer",
        can_call_time: true,
      },
      {
        org_id: activeOrgId,
        user_id: plainOrgUserId,
        role: "organizer",
        can_call_time: false,
      },
      {
        org_id: activeOrgId,
        user_id: orgAdminUserId,
        role: "admin",
        can_call_time: false,
      },
      {
        org_id: suspendedOrgId,
        user_id: orgAdminUserId,
        role: "admin",
        can_call_time: false,
      },
    ]);
    if (mErr) throw mErr;

    const { error: pErr } = await admin.from("people").insert([
      {
        id: newSupporterPersonId,
        org_id: activeOrgId,
        first_name: "New",
        last_name: "Supporter",
        email: newSupporterEmail,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(newSupporterPersonId),
      },
      {
        id: conflictPersonId,
        org_id: activeOrgId,
        first_name: "Conflict",
        last_name: "Person",
        email: conflictEmail,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(conflictPersonId),
      },
      {
        id: staffOrgPersonId,
        org_id: activeOrgId,
        first_name: "Staff",
        last_name: "Organizer",
        email: staffOrgEmail,
        unsubscribe_key_version: 1,
        unsubscribe_token_hash: unsubHash(staffOrgPersonId),
      },
    ]);
    if (pErr) throw pErr;

    // Pre-link conflictPersonId to conflictOwnerUserId (different from conflictAttackerUserId)
    const { error: paErr } = await admin.from("person_accounts").insert({
      org_id: activeOrgId,
      person_id: conflictPersonId,
      user_id: conflictOwnerUserId,
    });
    if (paErr) throw paErr;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    const allUsers = [...createdUserIds];
    if (linkedSupporterUserId && !allUsers.includes(linkedSupporterUserId)) {
      allUsers.push(linkedSupporterUserId);
    }
    for (const id of allUsers) {
      await admin.auth.admin.deleteUser(id);
    }
    void conflictAttackerUserId;
    void outsiderUserId;
  });

  it("enforces validation, Turnstile, anti-enumeration, and zero request-time linking on supporter-access", async () => {
    const ipBase = `10.${Number.parseInt(randomUUID().slice(0, 2), 16)}.${Number.parseInt(randomUUID().slice(0, 2), 16)}`;
    // Malformed JSON -> 400
    const badJsonReq = makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `${ipBase}.1` },
    });
    const badJsonRes = await supporterAccessPost(badJsonReq, {
      params: Promise.resolve({ orgSlug: activeOrgSlug }),
    });
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.headers.get("cache-control")).toBe("no-store");

    // Zod invalid -> 422
    mockTurnstileFetch(true);
    const badZodRes = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${ipBase}.2` },
        json: { email: "not-an-email", turnstile_token: "tok" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    expect(badZodRes.status).toBe(422);
    expect(badZodRes.headers.get("cache-control")).toBe("no-store");

    // Turnstile failure -> 400 turnstile_failed
    mockTurnstileFetch(false);
    const badTurnstileRes = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${ipBase}.3` },
        json: { email: newSupporterEmail, turnstile_token: "bad" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    expect(badTurnstileRes.status).toBe(400);
    const turnstileJson = (await badTurnstileRes.json()) as { code?: string };
    expect(turnstileJson.code).toBe("turnstile_failed");

    // Anti-enumeration: unknown email & suspended org return identical 200 payload
    mockTurnstileFetch(true);
    const unknownRes = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${ipBase}.4` },
        json: {
          email: `nobody-${randomUUID().slice(0, 6)}@example.com`,
          turnstile_token: "ok",
        },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    const suspRes = await supporterAccessPost(
      makeRequest(`/api/orgs/${suspendedOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${ipBase}.5` },
        json: { email: newSupporterEmail, turnstile_token: "ok" },
      }),
      { params: Promise.resolve({ orgSlug: suspendedOrgSlug }) },
    );
    expect(unknownRes.status).toBe(200);
    expect(suspRes.status).toBe(200);
    const unknownBody = await unknownRes.json();
    const suspBody = await suspRes.json();
    expect(unknownBody).toEqual(suspBody);
    expect(unknownBody).toEqual({
      ok: true,
      message:
        "If a supporter record exists for that email, a sign-in link has been sent.",
    });

    // Zero person_accounts created at request time
    const { data: paCheck } = await admin
      .from("person_accounts")
      .select("id")
      .eq("person_id", newSupporterPersonId);
    expect(paCheck).toEqual([]);
  });

  it("enforces per-email (5/15m) and per-IP (10/15m) rate limits on supporter-access", async () => {
    mockTurnstileFetch(true);
    const emailTarget = `rl-${randomUUID().slice(0, 6)}@example.com`;
    const runTag = Number.parseInt(randomUUID().slice(0, 2), 16);
    const runTag2 = Number.parseInt(randomUUID().slice(0, 2), 16);
    for (let i = 0; i < 5; i++) {
      const res = await supporterAccessPost(
        makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
          method: "POST",
          headers: { "x-forwarded-for": `10.${runTag}.${runTag2}.${i + 1}` },
          json: { email: emailTarget, turnstile_token: "ok" },
        }),
        { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
      );
      expect(res.status).toBe(200);
    }
    const sixthEmail = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `10.${runTag}.${runTag2}.99` },
        json: { email: emailTarget, turnstile_token: "ok" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    expect(sixthEmail.status).toBe(429);

    const sharedIp = `10.${runTag}.${(runTag2 + 1) % 250}.50`;
    for (let i = 0; i < 10; i++) {
      const res = await supporterAccessPost(
        makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
          method: "POST",
          headers: { "x-forwarded-for": sharedIp },
          json: {
            email: `ip-${i}-${randomUUID().slice(0, 4)}@example.com`,
            turnstile_token: "ok",
          },
        }),
        { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
      );
      expect(res.status).toBe(200);
    }
    const eleventhIp = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": sharedIp },
        json: { email: `ip-11@example.com`, turnstile_token: "ok" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    expect(eleventhIp.status).toBe(429);
  });

  it("completes scanner-safe supporter activation via Mailpit -> GET/POST /auth/confirm, links once, and is idempotent", async () => {
    mockTurnstileFetch(true);
    const afterIso = new Date().toISOString();

    const actIpBase = `10.${Number.parseInt(randomUUID().slice(0, 2), 16)}.${Number.parseInt(randomUUID().slice(0, 2), 16)}`;
    const accessRes = await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${actIpBase}.1` },
        json: { email: newSupporterEmail, turnstile_token: "ok" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    expect(accessRes.status).toBe(200);
    expect(accessRes.headers.get("cache-control")).toBe("no-store");

    // Still zero person_accounts before OTP verification
    const { data: beforeVerify } = await admin
      .from("person_accounts")
      .select("id")
      .eq("person_id", newSupporterPersonId);
    expect(beforeVerify).toEqual([]);

    const link = await waitForAnyConfirmLink({
      recipientEmail: newSupporterEmail,
      afterIso,
    });
    expect(decodeURIComponent(link.redirectTo ?? "")).toContain(
      `/app/${activeOrgSlug}/me`,
    );

    // Scanner-safe GET renders hidden next input and still links nothing
    const getRes = await confirmGet(makeRequest(link.url));
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(getRes.headers.get("cache-control")).toBe("no-store");
    const html = await getRes.text();
    expect(html).toContain(`name="next" value="/app/${activeOrgSlug}/me"`);

    const { data: afterGet } = await admin
      .from("person_accounts")
      .select("id")
      .eq("person_id", newSupporterPersonId);
    expect(afterGet).toEqual([]);

    // POST /auth/confirm verifies OTP, links once, and redirects to /app/[orgSlug]/me
    const jar = new CookieJar();
    const postRes = await confirmPost(
      makeRequest("/auth/confirm", {
        method: "POST",
        form: {
          token_hash: link.tokenHash,
          type: link.type,
          next: `/app/${activeOrgSlug}/me`,
        },
      }),
    );
    jar.updateFromResponse(postRes);
    expect(postRes.status).toBe(303);
    expect(new URL(postRes.headers.get("location")!).pathname).toBe(
      `/app/${activeOrgSlug}/me`,
    );

    const { data: linkedRows } = await admin
      .from("person_accounts")
      .select("user_id, person_id")
      .eq("org_id", activeOrgId)
      .eq("person_id", newSupporterPersonId);
    expect(linkedRows?.length).toBe(1);
    linkedSupporterUserId = linkedRows![0]!.user_id;

    // requireSupporterOrMember succeeds for linked supporter
    const guardOk = await requireSupporterOrMember(
      makeRequest(`/api/orgs/${activeOrgSlug}/me`, { jar }),
      { orgSlug: activeOrgSlug },
    );
    expect(guardOk.ok).toBe(true);
    if (guardOk.ok) {
      expect(guardOk.membership).toBeNull();
      expect(guardOk.personAccount?.personId).toBe(newSupporterPersonId);
    }

    // Second sign-in is idempotent (no duplicate person_accounts or audit_log)
    const afterIso2 = new Date().toISOString();
    await supporterAccessPost(
      makeRequest(`/api/orgs/${activeOrgSlug}/supporter-access`, {
        method: "POST",
        headers: { "x-forwarded-for": `${actIpBase}.2` },
        json: { email: newSupporterEmail, turnstile_token: "ok" },
      }),
      { params: Promise.resolve({ orgSlug: activeOrgSlug }) },
    );
    const link2 = await waitForAnyConfirmLink({
      recipientEmail: newSupporterEmail,
      afterIso: afterIso2,
    });
    const postRes2 = await confirmPost(
      makeRequest("/auth/confirm", {
        method: "POST",
        form: {
          token_hash: link2.tokenHash,
          type: link2.type,
          next: `/app/${activeOrgSlug}/me`,
        },
      }),
    );
    expect(postRes2.status).toBe(303);

    const { count: linkAuditCount } = await admin
      .from("audit_log")
      .select("*", { count: "exact", head: true })
      .eq("org_id", activeOrgId)
      .eq("action", "person_account.linked")
      .eq("target_id", newSupporterPersonId);
    expect(linkAuditCount).toBe(1);
  });

  it("fails closed on person_account conflict without overwriting and preserves staff role on login", async () => {
    // Conflict user signs in via login + POST /auth/confirm
    const afterConflict = new Date().toISOString();
    await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        json: { email: conflictEmail },
      }),
    );
    const conflictLink = await waitForAnyConfirmLink({
      recipientEmail: conflictEmail,
      afterIso: afterConflict,
    });
    await confirmPost(
      makeRequest("/auth/confirm", {
        method: "POST",
        form: { token_hash: conflictLink.tokenHash, type: conflictLink.type },
      }),
    );

    const { data: paRow } = await admin
      .from("person_accounts")
      .select("user_id")
      .eq("org_id", activeOrgId)
      .eq("person_id", conflictPersonId)
      .single();
    expect(paRow?.user_id).toBe(conflictOwnerUserId);

    const { data: conflictAudits } = await admin
      .from("audit_log")
      .select("action")
      .eq("org_id", activeOrgId)
      .eq("action", "person_account.link_conflict")
      .eq("target_id", conflictPersonId);
    expect(conflictAudits?.length).toBe(1);

    // Staff organizer signs in -> linked in person_accounts, role preserved, routed to /app/[orgSlug]
    const afterStaff = new Date().toISOString();
    await loginPost(
      makeRequest("/api/auth/login", {
        method: "POST",
        json: { email: staffOrgEmail },
      }),
    );
    const staffLink = await waitForAnyConfirmLink({
      recipientEmail: staffOrgEmail,
      afterIso: afterStaff,
    });
    const staffConfirmRes = await confirmPost(
      makeRequest("/auth/confirm", {
        method: "POST",
        form: { token_hash: staffLink.tokenHash, type: staffLink.type },
      }),
    );
    expect(staffConfirmRes.status).toBe(303);
    expect(new URL(staffConfirmRes.headers.get("location")!).pathname).toBe(
      `/app/${activeOrgSlug}`,
    );

    const { data: staffPa } = await admin
      .from("person_accounts")
      .select("user_id")
      .eq("org_id", activeOrgId)
      .eq("person_id", staffOrgPersonId)
      .single();
    expect(staffPa?.user_id).toBe(staffOrgUserId);

    const { data: staffMembership } = await admin
      .from("memberships")
      .select("role")
      .eq("org_id", activeOrgId)
      .eq("user_id", staffOrgUserId)
      .single();
    expect(staffMembership?.role).toBe("organizer");
  });

  it("enforces per-org requireOrgFinancialAccess (can_call_time aal1 vs aal2) and requireSupporterOrMember", async () => {
    // Plain organizer -> 403 forbidden
    const plainJar = await signInUserViaMagicLink(plainOrgEmail);
    const plainFin = await requireOrgFinancialAccess(
      makeRequest(`/api/orgs/${activeOrgSlug}/people`, { jar: plainJar }),
      { orgSlug: activeOrgSlug, requireActiveOrg: true },
    );
    expect(plainFin.ok).toBe(false);
    if (!plainFin.ok) {
      expect(plainFin.response.status).toBe(403);
      expect(((await plainFin.response.json()) as { code: string }).code).toBe(
        "forbidden",
      );
    }

    // Unlinked staff organizer is allowed by requireSupporterOrMember (personAccount: null)
    const plainMember = await requireSupporterOrMember(
      makeRequest(`/api/orgs/${activeOrgSlug}/me`, { jar: plainJar }),
      { orgSlug: activeOrgSlug },
    );
    expect(plainMember.ok).toBe(true);
    if (plainMember.ok) {
      expect(plainMember.membership?.role).toBe("organizer");
      expect(plainMember.personAccount).toBeNull();
    }

    // Unrelated user -> 403 forbidden
    const outJar = await signInUserViaMagicLink(outsiderEmail);
    const outRes = await requireSupporterOrMember(
      makeRequest(`/api/orgs/${activeOrgSlug}/me`, { jar: outJar }),
      { orgSlug: activeOrgSlug },
    );
    expect(outRes.ok).toBe(false);
    if (!outRes.ok) {
      expect(outRes.response.status).toBe(403);
    }

    // Organizer + can_call_time at aal1 -> requiresMfa stays FALSE, financial guard returns mfa_required
    const ctJar = await signInUserViaMagicLink(callTimeEmail);
    const ctReq = makeRequest(`/api/orgs/${activeOrgSlug}/people`, { jar: ctJar });
    const { supabase: ctSupa } = createSupabaseRouteClient(ctReq);
    const ctAuth = await resolveAuthState(ctSupa);
    expect(ctAuth?.requiresMfa).toBe(false);
    expect(ctAuth?.memberships[0]?.canCallTime).toBe(true);

    const ctAal1Fin = await requireOrgFinancialAccess(ctReq, {
      orgSlug: activeOrgSlug,
      requireActiveOrg: true,
    });
    expect(ctAal1Fin.ok).toBe(false);
    if (!ctAal1Fin.ok) {
      expect(ctAal1Fin.response.status).toBe(403);
      expect(((await ctAal1Fin.response.json()) as { code: string }).code).toBe(
        "mfa_required",
      );
    }

    // After TOTP enrollment/verification (aal2), financial guard succeeds
    await enrollAndVerifyTotp(ctJar);
    const ctAal2Fin = await requireOrgFinancialAccess(
      makeRequest(`/api/orgs/${activeOrgSlug}/people`, { jar: ctJar }),
      { orgSlug: activeOrgSlug, requireActiveOrg: true },
    );
    expect(ctAal2Fin.ok).toBe(true);

    // Admin aal1 -> mfa_required; admin aal2 -> ok; suspended org -> org_suspended
    const adminJar = await signInUserViaMagicLink(orgAdminEmail);
    const adminAal1 = await requireOrgFinancialAccess(
      makeRequest(`/api/orgs/${activeOrgSlug}/people`, { jar: adminJar }),
      { orgSlug: activeOrgSlug, requireActiveOrg: true },
    );
    expect(adminAal1.ok).toBe(false);
    if (!adminAal1.ok) {
      expect(((await adminAal1.response.json()) as { code: string }).code).toBe(
        "mfa_required",
      );
    }

    await enrollAndVerifyTotp(adminJar);
    const adminAal2 = await requireOrgFinancialAccess(
      makeRequest(`/api/orgs/${activeOrgSlug}/people`, { jar: adminJar }),
      { orgSlug: activeOrgSlug, requireActiveOrg: true },
    );
    expect(adminAal2.ok).toBe(true);

    const adminSusp = await requireOrgFinancialAccess(
      makeRequest(`/api/orgs/${suspendedOrgSlug}/people`, { jar: adminJar }),
      { orgSlug: suspendedOrgSlug, requireActiveOrg: true },
    );
    expect(adminSusp.ok).toBe(false);
    if (!adminSusp.ok) {
      expect(((await adminSusp.response.json()) as { code: string }).code).toBe(
        "org_suspended",
      );
    }
  });
});
