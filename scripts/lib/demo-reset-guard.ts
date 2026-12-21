const ALLOWED_LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
]);

export interface DemoResetGuardInput {
  nodeEnv: string | undefined;
  supabaseUrl: string | undefined;
}

/**
 * Guard ensuring `npm run db:reset:demo` can NEVER run in production
 * or against any non-localhost Supabase target.
 */
export function assertSafeDemoResetTarget(input: DemoResetGuardInput): void {
  if (input.nodeEnv === "production") {
    throw new Error(
      "Refusing to run db:reset:demo when NODE_ENV is 'production'.",
    );
  }

  if (!input.supabaseUrl || !input.supabaseUrl.trim()) {
    throw new Error(
      "Refusing to run db:reset:demo: NEXT_PUBLIC_SUPABASE_URL is missing.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(input.supabaseUrl.trim());
  } catch {
    throw new Error(
      "Refusing to run db:reset:demo: NEXT_PUBLIC_SUPABASE_URL is not a valid URL.",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Refusing to run db:reset:demo: unsupported protocol '${parsed.protocol}'.`,
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOCAL_HOSTNAMES.has(hostname)) {
    throw new Error(
      `Refusing to run db:reset:demo against non-localhost host '${hostname}'. Only localhost, 127.0.0.1, and ::1 are allowed.`,
    );
  }
}
