import { createHmac } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest, type NextResponse } from "next/server";
import { resetServerEnvCache } from "@/lib/env";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

export const MAILPIT_URL = "http://127.0.0.1:54324";
export const APP_ORIGIN = "http://localhost:3000";

export class CookieJar {
  private readonly cookies = new Map<string, string>();

  updateFromResponse(response: NextResponse): void {
    for (const cookie of response.cookies.getAll()) {
      if (cookie.value === "" || cookie.maxAge === 0) {
        this.cookies.delete(cookie.name);
      } else {
        this.cookies.set(cookie.name, cookie.value);
      }
    }
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  hasCookies(): boolean {
    return this.cookies.size > 0;
  }
}

export function makeRequest(
  urlPath: string,
  options?: {
    method?: string;
    jar?: CookieJar;
    json?: unknown;
    form?: Record<string, string>;
    headers?: Record<string, string>;
  },
): NextRequest {
  const headers = new Headers(options?.headers);
  if (options?.jar?.hasCookies()) {
    headers.set("cookie", options.jar.toHeader());
  }

  let body: string | undefined;
  if (options?.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.json);
  } else if (options?.form !== undefined) {
    headers.set("content-type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(options.form).toString();
  }

  return new NextRequest(new URL(urlPath, APP_ORIGIN), {
    method: options?.method ?? "GET",
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

function decodeBase32(base32: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = base32.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid base32 character: ${ch}`);
    }
    bits += idx.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/**
 * Generates an RFC 6238 6-digit TOTP code (SHA-1, 30s period) using Node crypto.
 */
export function generateTotpCode(
  base32Secret: string,
  timeStepOffset = 0,
): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + timeStepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

interface MailpitMessageSummary {
  ID: string;
  To: Array<{ Address: string }>;
  Created: string;
}

interface MailpitMessageDetail {
  HTML: string;
  Text: string;
  Subject: string;
}

export async function waitForConfirmLink(params: {
  recipientEmail: string;
  expectedType: "invite" | "magiclink";
  afterIso?: string;
  timeoutMs?: number;
}): Promise<{ url: string; tokenHash: string; type: string }> {
  const target = params.recipientEmail.toLowerCase();
  const deadline = Date.now() + (params.timeoutMs ?? 10_000);
  const afterMs = params.afterIso ? Date.parse(params.afterIso) - 2000 : 0;

  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages`);
    if (res.ok) {
      const data = (await res.json()) as {
        messages?: MailpitMessageSummary[];
      };
      const matches = (data.messages ?? []).filter(
        (m) =>
          m.To.some((to) => to.Address.toLowerCase() === target) &&
          Date.parse(m.Created) >= afterMs,
      );

      for (const summary of matches) {
        const detailRes = await fetch(`${MAILPIT_URL}/api/v1/message/${summary.ID}`);
        if (!detailRes.ok) {
          continue;
        }
        const detail = (await detailRes.json()) as MailpitMessageDetail;
        const body = `${detail.HTML}\n${detail.Text}`.replaceAll("&amp;", "&");
        const regex = /https?:\/\/[^\s"'<>]+\/auth\/confirm\?[^\s"'<>]+/i;
        const match = body.match(regex);
        if (match) {
          const parsed = new URL(match[0]);
          const tokenHash = parsed.searchParams.get("token_hash") ?? "";
          const type = parsed.searchParams.get("type") ?? "";
          if (tokenHash && type === params.expectedType) {
            return { url: match[0], tokenHash, type };
          }
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out waiting for Mailpit ${params.expectedType} email to ${params.recipientEmail}`,
  );
}

/**
 * Signs a test user in via a real GoTrue magic link through POST /auth/confirm
 * and returns an authenticated CookieJar (starting at aal1).
 */
export async function signInUserViaMagicLink(email: string): Promise<CookieJar> {
  const { POST: loginPost } = await import("@/app/api/auth/login/route");
  const { POST: confirmPost } = await import("@/app/auth/confirm/route");

  const afterIso = new Date().toISOString();
  const loginRes = await loginPost(
    makeRequest("/api/auth/login", { method: "POST", json: { email } }),
  );
  if (loginRes.status !== 200) {
    throw new Error(`Expected login 200, got ${loginRes.status}`);
  }

  const link = await waitForConfirmLink({
    recipientEmail: email,
    expectedType: "magiclink",
    afterIso,
  });

  const jar = new CookieJar();
  const confirmRes = await confirmPost(
    makeRequest("/auth/confirm", {
      method: "POST",
      jar,
      json: { token_hash: link.tokenHash, type: link.type },
      headers: { accept: "application/json" },
    }),
  );
  jar.updateFromResponse(confirmRes);
  if (confirmRes.status !== 200 || !jar.hasCookies()) {
    throw new Error(`Magic link sign-in failed with status ${confirmRes.status}`);
  }
  return jar;
}

/**
 * Enrolls & verifies a TOTP factor for the jar's user, upgrading cookies to aal2.
 */
export async function enrollAndVerifyTotp(jar: CookieJar): Promise<{
  factorId: string;
  secret: string;
}> {
  const { POST: enrollPost } = await import("@/app/api/mfa/enroll/route");
  const { POST: verifyPost } = await import("@/app/api/mfa/verify/route");

  const enrollRes = await enrollPost(
    makeRequest("/api/mfa/enroll", { method: "POST", jar }),
  );
  jar.updateFromResponse(enrollRes);
  if (enrollRes.status !== 200) {
    throw new Error(`MFA enroll failed with status ${enrollRes.status}: ${await enrollRes.text()}`);
  }
  const enrolled = (await enrollRes.json()) as {
    factorId: string;
    secret: string;
  };

  // Avoid 30s TOTP window boundary flakes and retry once on clock tick skew
  const msIntoWindow = Date.now() % 30_000;
  if (msIntoWindow > 28_500) {
    await new Promise((resolve) => setTimeout(resolve, 30_000 - msIntoWindow + 100));
  }

  let verifyRes: Awaited<ReturnType<typeof verifyPost>> | undefined;
  let lastBody = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const code = generateTotpCode(enrolled.secret);
    verifyRes = await verifyPost(
      makeRequest("/api/mfa/verify", {
        method: "POST",
        jar,
        json: { factorId: enrolled.factorId, code },
      }),
    );
    jar.updateFromResponse(verifyRes);
    if (verifyRes.status === 200) {
      return { factorId: enrolled.factorId, secret: enrolled.secret };
    }
    lastBody = await verifyRes.text();
    if (verifyRes.status !== 400 || attempt === 1) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(
    `MFA verify failed with status ${verifyRes?.status ?? "unknown"}: ${lastBody}`,
  );
}
