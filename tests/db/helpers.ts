import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import type { Database } from "@/lib/supabase/database.types";
import { deriveVersionedToken } from "@/lib/tokens";

export const TEST_TOKEN_SECRET_V1 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export const TEST_TOKEN_SECRETS: Record<string, string> = {
  "1": TEST_TOKEN_SECRET_V1,
};

export interface LocalSupabaseEnv {
  apiUrl: string;
  dbUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  jwtSecret: string;
}

let cachedLocalEnv: LocalSupabaseEnv | null = null;

export function getLocalSupabaseEnv(): LocalSupabaseEnv {
  if (cachedLocalEnv) {
    return cachedLocalEnv;
  }

  let statusJson: Record<string, string> = {};
  try {
    const raw = execFileSync(
      "npx",
      ["supabase", "status", "-o", "json"],
      { encoding: "utf8" },
    );
    statusJson = JSON.parse(raw) as Record<string, string>;
  } catch {
    // Fall back to explicit env vars if CLI status output is unavailable.
  }

  const apiUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    statusJson.API_URL ??
    "http://127.0.0.1:54321";
  const dbUrl =
    process.env.SUPABASE_DB_URL ??
    statusJson.DB_URL ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? statusJson.ANON_KEY ?? "";
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ?? statusJson.SERVICE_ROLE_KEY ?? "";
  const jwtSecret =
    process.env.SUPABASE_JWT_SECRET ?? statusJson.JWT_SECRET ?? "";

  if (!anonKey || !serviceRoleKey || !jwtSecret) {
    throw new Error(
      "Local Supabase keys not found. Ensure `npx supabase start` is running before running tests/db.",
    );
  }

  cachedLocalEnv = { apiUrl, dbUrl, anonKey, serviceRoleKey, jwtSecret };
  return cachedLocalEnv;
}

export function createAdminClient(): SupabaseClient<Database> {
  const env = getLocalSupabaseEnv();
  return createClient<Database>(env.apiUrl, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createAnonClient(): SupabaseClient<Database> {
  const env = getLocalSupabaseEnv();
  return createClient<Database>(env.apiUrl, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function mintAuthenticatedJwt(params: {
  userId: string;
  aal: "aal1" | "aal2";
  email?: string;
}): string {
  const env = getLocalSupabaseEnv();
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      aud: "authenticated",
      role: "authenticated",
      sub: params.userId,
      email: params.email ?? "test@example.com",
      aal: params.aal,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", env.jwtSecret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export function createAuthClient(params: {
  userId: string;
  aal: "aal1" | "aal2";
  email?: string;
}): SupabaseClient<Database> {
  const env = getLocalSupabaseEnv();
  const jwt = mintAuthenticatedJwt(params);
  return createClient<Database>(env.apiUrl, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${jwt}`,
      },
    },
  });
}

export async function withPgClient<T>(
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const env = getLocalSupabaseEnv();
  const client = new pg.Client({ connectionString: env.dbUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export function uniqueSlug(prefix: string): string {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
  return `${prefix}-${suffix}`;
}

export function makePersonInsert(orgId: string, email: string) {
  const id = randomUUID();
  const token = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion: 1,
    rowId: id,
    secrets: TEST_TOKEN_SECRETS,
  });
  return {
    id,
    org_id: orgId,
    first_name: "Test",
    last_name: "Volunteer",
    email: email.toLowerCase(),
    unsubscribe_key_version: 1,
    unsubscribe_token_hash: token.tokenHash,
  };
}
