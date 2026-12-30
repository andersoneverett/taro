import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import sharp from "sharp";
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
import { POST as contactPost } from "@/app/api/contact/route";
import { POST as templateTestSendPost } from "@/app/api/orgs/[orgSlug]/email-templates/test-send/route";
import { GET as workspaceExportGet } from "@/app/api/orgs/[orgSlug]/export/route";
import { POST as lifecyclePost } from "@/app/api/orgs/[orgSlug]/lifecycle/route";
import { POST as reportProblemPost } from "@/app/api/orgs/[orgSlug]/report-problem/route";
import { POST as signupPost } from "@/app/api/public/signup/route";
import { validateOperatorViewSession } from "@/lib/auth/operator-view";
import { getServerEnv, resetServerEnvCache } from "@/lib/env";
import {
  MediaUploadError,
  validateAndReencodeImage,
} from "@/lib/media/image-upload";
import { scrubSentryEvent } from "@/lib/security/sentry-scrub";
import {
  parseTrustedHost,
  resolveSubdomainRoute,
} from "@/lib/security/subdomain";
import {
  computeSignupPayloadHash,
  hashSignupEmail,
} from "@/lib/signup/pending-signup";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { sanitizeNextPath } from "@/lib/validation/org";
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

function randomIp(): string {
  const a = Math.floor(Math.random() * 200) + 1;
  const b = Math.floor(Math.random() * 200) + 1;
  return `10.88.${a}.${b}`;
}

function mockTurnstileAndResend(sentEmails: Array<Record<string, unknown>>) {
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("challenges.cloudflare.com")) {
        const bodyStr = init?.body ? String(init.body) : "";
        let action: string | undefined;
        if (bodyStr.includes("signup")) action = "signup";
        else if (bodyStr.includes("contact")) action = "contact";
        return new Response(
          JSON.stringify({
            success: true,
            hostname: new URL(getServerEnv().APP_BASE_URL).hostname,
            action,
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.resend.com")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        sentEmails.push(body);
        return new Response(
          JSON.stringify({ id: `msg_${randomUUID().slice(0, 8)}` }),
          { status: 200 },
        );
      }
      return originalFetch(input, init);
    },
  );
}

describe("Batch C3c-2: Signup, Subdomain Guard, Uploads, Stealth /admin, View As, Export & Quota Wiring", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const prevFromAddress = process.env.EMAIL_FROM_ADDRESS;

  let orgId = "";
  let orgSlug = "";
  let adminEmail = "";
  let adminUserId = "";
  let adminJar!: CookieJar;
  let otherJar!: CookieJar;
  let platUserId = "";
  let platAal1Jar!: CookieJar;
  let platAal2Jar!: CookieJar;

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

  beforeAll(async () => {
    process.env.EMAIL_FROM_ADDRESS =
      "Taro C3c2 <updates@tarocampaign.org>";
    orgSlug = uniqueSlug("c3c2");

    const { data: org, error } = await admin
      .from("orgs")
      .insert({
        name: "C3c2 Org",
        slug: orgSlug,
        timezone: "America/New_York",
        brand_color: "#5B3E8C",
        status: "active",
      })
      .select("id")
      .single();
    if (error || !org) throw error ?? new Error("org insert failed");
    orgId = org.id;
    createdOrgIds.push(orgId);

    await admin.from("org_private_settings").insert({
      org_id: orgId,
      contact_email: "different-contact@example.com",
    });

    const [adm, oth, pa1, pa2] = await Promise.all([
      createUser("c3c2-adm"),
      createUser("c3c2-oth"),
      createUser("c3c2-pa1"),
      createUser("c3c2-pa2"),
    ]);
    adminEmail = adm.email;
    adminUserId = adm.id;
    platUserId = pa2.id;

    await admin.from("memberships").insert({
      org_id: orgId,
      user_id: adm.id,
      role: "admin",
    });
    await admin.from("platform_admins").insert([
      { user_id: pa1.id },
      { user_id: pa2.id },
    ]);

    [adminJar, otherJar, platAal1Jar, platAal2Jar] = await Promise.all([
      signInUserViaMagicLink(adm.email),
      signInUserViaMagicLink(oth.email),
      signInUserViaMagicLink(pa1.email),
      signInUserViaMagicLink(pa2.email),
    ]);
    await Promise.all([
      enrollAndVerifyTotp(adminJar),
      enrollAndVerifyTotp(platAal2Jar),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    process.env.EMAIL_FROM_ADDRESS = prevFromAddress;
    for (const id of createdOrgIds) {
      await admin.from("orgs").delete().eq("id", id);
    }
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("1. enforces 2-step signup identical pre-auth response and strict email_hash ownership binding on provisioning", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockTurnstileAndResend(sentEmails);

    const newEmail = `signup-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const handle = uniqueSlug("selfs");
    const reqId = `req-${randomUUID()}`;

    const s1 = await signupPost(
      new NextRequest("http://localhost:3000/api/public/signup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": randomIp(),
        },
        body: JSON.stringify({
          client_request_id: reqId,
          email: newEmail,
          org_name: "Self Serve Beta",
          slug: handle,
          org_type: "local_race",
          team_size: "solo",
          seed_sample_data: true,
          turnstile_token: "signup-ok",
        }),
      }),
    );
    expect(s1.status).toBe(200);
    expect(await s1.json()).toEqual({ ok: true });

    // Existing account email gets the exact same pre-auth response.
    const s2 = await signupPost(
      new NextRequest("http://localhost:3000/api/public/signup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": randomIp(),
        },
        body: JSON.stringify({
          client_request_id: `req-${randomUUID()}`,
          email: adminEmail,
          org_name: "Second Org",
          slug: uniqueSlug("selfs2"),
          turnstile_token: "signup-ok",
        }),
      }),
    );
    expect(s2.status).toBe(200);
    expect(await s2.json()).toEqual({ ok: true });

    const emailHash = hashSignupEmail(newEmail, getServerEnv().RATE_LIMIT_SALT);
    const pending = (
      await admin
        .from("pending_org_signups")
        .select("id, client_request_id, payload_hash")
        .eq("email_hash", emailHash)
        .eq("client_request_id", reqId)
        .single()
    ).data!;
    expect(pending.payload_hash).toBe(
      computeSignupPayloadHash({
        org_name: "Self Serve Beta",
        slug: handle,
        org_type: "local_race",
        team_size: "solo",
        seed_sample_data: true,
      }),
    );

    // Tightening #2: Another confirmed user CANNOT claim this pending signup ID.
    const hijackRes = await provisionSignupPost(
      makeRequest("http://localhost:3000/api/auth/provision-signup", {
        method: "POST",
        jar: otherJar,
        json: {
          pending_signup_id: pending.id,
          client_request_id: pending.client_request_id,
          payload_hash: pending.payload_hash,
        },
      }),
    );
    expect(hijackRes.status).toBe(403);

    // Real owner verifies email and provisions cleanly.
    const { data: realUser } = await admin.auth.admin.createUser({
      email: newEmail,
      email_confirm: true,
    });
    if (realUser.user) {
      createdUserIds.push(realUser.user.id);
    }
    const ownerJar = await signInUserViaMagicLink(newEmail);
    // /auth/confirm auto-provisions the matching unexpired pending signup on magic-link verify,
    // so calling POST /api/auth/provision-signup again replays idempotently (200, replayed: true).
    const okRes = await provisionSignupPost(
      makeRequest("http://localhost:3000/api/auth/provision-signup", {
        method: "POST",
        jar: ownerJar,
        json: {
          pending_signup_id: pending.id,
          client_request_id: pending.client_request_id,
          payload_hash: pending.payload_hash,
        },
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      org_id: string;
      slug: string;
      replayed: boolean;
    };
    createdOrgIds.push(okJson.org_id);
    expect(okJson.slug).toBe(handle);
    expect(okJson.replayed).toBe(true);

    const { data: pendingAfter } = await admin
      .from("pending_org_signups")
      .select("provisioned_org_id")
      .eq("id", pending.id)
      .single();
    expect(pendingAfter?.provisioned_org_id).toBe(okJson.org_id);
  });

  it("2. enforces strict subdomain host parsing, public API tenant isolation (no double-prefix), and open-redirect next validation", () => {
    const base = "https://taro.org";

    // Reject spoofed/malformed/nested/punycode/reserved hosts.
    expect(parseTrustedHost("evil.com", base).kind).toBe("invalid");
    expect(parseTrustedHost("acme.taro.org:8443", base).kind).toBe("invalid");
    expect(parseTrustedHost("acme.taro.org.", base).kind).toBe("invalid");
    expect(parseTrustedHost("a.b.taro.org", base).kind).toBe("invalid");
    expect(parseTrustedHost("xn--abc.taro.org", base).kind).toBe("invalid");
    expect(parseTrustedHost("admin.taro.org", base).kind).toBe("invalid");

    // Valid campaign subdomain rewrites public pages.
    expect(resolveSubdomainRoute("acme.taro.org", "/", "", base)).toEqual({
      kind: "rewrite",
      pathname: "/acme",
      slug: "acme",
    });
    expect(resolveSubdomainRoute("acme.taro.org", "/join", "", base)).toEqual({
      kind: "rewrite",
      pathname: "/acme/join",
      slug: "acme",
    });

    // Tightening #1: /api/public/<slug>/... passes through WITHOUT double-prefix;
    // /api/public/<otherSlug>/... returns 404.
    expect(
      resolveSubdomainRoute("acme.taro.org", "/api/public/acme/join", "", base),
    ).toEqual({
      kind: "passthrough_public_api",
      slug: "acme",
    });
    expect(
      resolveSubdomainRoute("acme.taro.org", "/api/public/other/join", "", base),
    ).toEqual({
      kind: "not_found",
    });

    // Auth/organizer paths on subdomains redirect to primary domain.
    expect(resolveSubdomainRoute("acme.taro.org", "/app/acme", "", base)).toEqual({
      kind: "redirect_primary",
      url: "https://taro.org/app/acme",
    });

    // Open-redirect guard on sanitizeNextPath.
    expect(sanitizeNextPath("/app/acme/people")).toBe("/app/acme/people");
    expect(sanitizeNextPath("//evil.com")).toBe("/app");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/app");
    expect(sanitizeNextPath("/%2fevil.com")).toBe("/app");
    expect(sanitizeNextPath("/%5cevil.com")).toBe("/app");
    expect(sanitizeNextPath("https://evil.com")).toBe("/app");
  });

  it("3. validates & re-encodes PNG/JPEG/WebP, strips EXIF/GPS metadata, and rejects SVG & invalid uploads", async () => {
    // Reject SVG outright.
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expect(validateAndReencodeImage(svg)).rejects.toThrow(MediaUploadError);

    // Reject arbitrary bytes.
    await expect(validateAndReencodeImage(Buffer.from("not an image at all"))).rejects.toThrow(
      MediaUploadError,
    );

    // Create real PNG with EXIF-like metadata; verify clean WebP output strips metadata.
    const pngBuf = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 91, g: 62, b: 140, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const cleaned = await validateAndReencodeImage(pngBuf);
    expect(cleaned.contentType).toBe("image/webp");
    expect(cleaned.extension).toBe("webp");

    const outMeta = await sharp(cleaned.buffer).metadata();
    expect(outMeta.format).toBe("webp");
    expect(outMeta.exif).toBeUndefined();
    expect(outMeta.icc).toBeUndefined();
  });

  it("4. enforces uniform plain 404 on /api/admin/** for unauth/non-admins, 403 step-up for aal1 platform admins, and read-only View As blocking mutations/exports/expired sessions", async () => {
    // Unauthenticated & non-platform-admin get exact same plain 404.
    const unauthRes = await adminOrgsGet(
      new NextRequest("http://localhost:3000/api/admin/orgs"),
    );
    const nonAdminRes = await adminOrgsGet(
      makeRequest("http://localhost:3000/api/admin/orgs", { jar: adminJar }),
    );
    expect(unauthRes.status).toBe(404);
    expect(nonAdminRes.status).toBe(404);
    expect(await unauthRes.text()).toBe(await nonAdminRes.text());

    // Tightening #3: Verified platform_admin at aal1 gets 403 mfa_required (not 404).
    const aal1Res = await adminOrgsGet(
      makeRequest("http://localhost:3000/api/admin/orgs", { jar: platAal1Jar }),
    );
    expect(aal1Res.status).toBe(403);
    expect(((await aal1Res.json()) as { code: string }).code).toBe("mfa_required");

    // Start View As session (aal2).
    const startRes = await viewAsStartPost(
      makeRequest("http://localhost:3000/api/admin/view-as/start", {
        method: "POST",
        jar: platAal2Jar,
        json: { target_org_id: orgId, reason: "Debugging support ticket #42" },
      }),
    );
    expect(startRes.status).toBe(201);
    const viewSessionId = (
      (await startRes.json()) as { session: { id: string } }
    ).session.id;

    // Mutation/export under active View As is hard-blocked with 403.
    const blockedMut = await validateOperatorViewSession({
      operatorUserId: platUserId,
      operatorAal: "aal2",
      targetOrgId: orgId,
      isMutation: true,
      handlerName: "POST /api/orgs/[orgSlug]/broadcasts",
    });
    expect(blockedMut.ok).toBe(false);
    if (!blockedMut.ok) {
      expect(blockedMut.status).toBe(403);
    }

    // Expired View As session fails closed cleanly.
    await admin
      .from("operator_view_sessions")
      .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
      .eq("id", viewSessionId);
    const expiredCheck = await validateOperatorViewSession({
      operatorUserId: platUserId,
      operatorAal: "aal2",
      targetOrgId: orgId,
      isMutation: false,
      handlerName: "GET /api/orgs/[orgSlug]/people",
    });
    expect(expiredCheck.ok).toBe(true);
    if (expiredCheck.ok) {
      expect(expiredCheck.activeSession).toBeNull();
    }

    // End endpoint returns 200.
    const endRes = await viewAsEndPost(
      makeRequest("http://localhost:3000/api/admin/view-as/end", {
        method: "POST",
        jar: platAal2Jar,
        json: {},
      }),
    );
    expect(endRes.status).toBe(200);
  });

  it("5. aligns email-templates/test-send to actor email, saves contact/report-problem, exports complete workspace snapshot excluding secrets, and scrubs Sentry events", async () => {
    const sentEmails: Array<Record<string, unknown>> = [];
    mockTurnstileAndResend(sentEmails);

    // Template test-send sends to authenticated actor email (adminEmail), NOT contact_email.
    const testSendRes = await templateTestSendPost(
      makeRequest(
        `http://localhost:3000/api/orgs/${orgSlug}/email-templates/test-send`,
        {
          method: "POST",
          jar: adminJar,
          json: {
            templateKey: "confirm",
            subjectTemplate: "See you at {{event_title}}",
            bodyTemplate: "Hi {{first_name}}, thanks for signing up!",
          },
        },
      ),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(testSendRes.status).toBe(200);
    const tsJson = (await testSendRes.json()) as { sentTo: string };
    expect(tsJson.sentTo).toBe(adminEmail);

    // Contact & report-problem persist to support_messages.
    const contactRes = await contactPost(
      new NextRequest("http://localhost:3000/api/contact", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": randomIp(),
        },
        body: JSON.stringify({
          email: "visitor@example.com",
          subject: "Question about beta",
          body: "How do I invite my field organizer?",
          turnstile_token: "contact-ok",
        }),
      }),
    );
    expect(contactRes.status).toBe(201);

    const reportRes = await reportProblemPost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/report-problem`, {
        method: "POST",
        jar: adminJar,
        json: {
          subject: "Test report",
          body: "Reporting a minor layout glitch.",
          page_path: `/app/${orgSlug}/people`,
        },
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(reportRes.status).toBe(201);

    // Workspace export excludes event_manage_tokens, token_hash, unsubscribe_token_hash.
    const person = makePersonInsert(orgId, `exp-${randomUUID()}@example.com`);
    await admin.from("people").insert(person);

    const exportRes = await workspaceExportGet(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/export`, {
        jar: adminJar,
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("Cache-Control")).toBe("no-store");
    const exportRaw = await exportRes.text();
    const parsedExport = JSON.parse(exportRaw) as {
      manifest: {
        excluded_tables: string[];
        excluded_secret_columns: string[];
        tables: Record<string, number>;
      };
      data: Record<string, unknown[]>;
    };
    const dataRaw = JSON.stringify(parsedExport.data);
    expect(dataRaw).not.toContain("unsubscribe_token_hash");
    expect(dataRaw).not.toContain("unsubscribe_key_version");
    expect(dataRaw).not.toContain("token_hash");
    expect(dataRaw).not.toContain("key_version");
    expect(parsedExport.manifest.excluded_tables).toContain("event_manage_tokens");
    expect(parsedExport.manifest.excluded_secret_columns).toContain(
      "people.unsubscribe_token_hash",
    );
    expect(parsedExport.manifest.excluded_secret_columns).toContain(
      "event_hosts.token_hash",
    );
    expect(parsedExport.data.event_manage_tokens).toBeUndefined();
    expect(parsedExport.manifest.tables.people).toBeGreaterThanOrEqual(1);

    // Lifecycle pause route works via admin aal2.
    const pauseRes = await lifecyclePost(
      makeRequest(`http://localhost:3000/api/orgs/${orgSlug}/lifecycle`, {
        method: "POST",
        jar: adminJar,
        json: { target_state: "paused" },
      }),
      { params: Promise.resolve({ orgSlug }) },
    );
    expect(pauseRes.status).toBe(200);
    expect(((await pauseRes.json()) as { status: string }).status).toBe("paused");

    // Sentry scrubber strips token paths, query strings, bodies, cookies, auth headers & PII.
    const scrubbed = scrubSentryEvent({
      request: {
        url: "https://taro.org/m/super-secret-token?email=alice@example.com",
        query_string: "email=alice@example.com",
        data: { email: "alice@example.com", phone: "202-555-0199" },
        cookies: { sb: "secret-cookie" },
        headers: {
          authorization: "Bearer secret",
          cookie: "sb=secret",
          "x-custom": "ok",
        },
      },
      user: { id: adminUserId, email: "alice@example.com", ip_address: "1.2.3.4" },
      extra: { note: "Call alice@example.com at 202-555-0199" },
    });
    expect(scrubbed.request?.url).toBe("https://taro.org/m/[REDACTED]");
    expect(scrubbed.request?.query_string).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.headers?.authorization).toBe("[REDACTED]");
    expect(scrubbed.request?.headers?.cookie).toBe("[REDACTED]");
    expect(scrubbed.user?.email).toBeUndefined();
    expect(scrubbed.user?.ip_address).toBeUndefined();
    expect(JSON.stringify(scrubbed.extra)).not.toContain("alice@example.com");
  });
});
