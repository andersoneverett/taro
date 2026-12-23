import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { cache } from "react";
import type { NextRequest, NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";

interface PendingCookie {
  name: string;
  value: string;
  options: CookieOptions;
}

/**
 * Server-only service_role client. Never expose to browser code.
 */
export function createSupabaseAdminClient(): SupabaseClient<Database> {
  const env = getServerEnv();
  return createClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    },
  );
}

/**
 * Non-persistent anon client used solely to trigger magic-link emails
 * without mutating the current request's session cookies.
 */
export function createSupabaseEphemeralAnonClient(): SupabaseClient<Database> {
  const env = getServerEnv();
  return createClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    },
  );
}

/**
 * Cookie-backed Supabase client for Server Components.
 * Deduplicated per request via React cache() so layout + page share one client.
 */
export const createSupabaseServerClient = cache(async () => {
  const env = getServerEnv();
  const cookieStore = await cookies();
  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: PendingCookie[]) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Server Components cannot mutate cookies; middleware refreshes sessions.
          }
        },
      },
    },
  );
});

/**
 * Cookie-backed Supabase client for Route Handlers.
 * Buffers Set-Cookie mutations so they can be reliably applied to any NextResponse.
 */
export function createSupabaseRouteClient(request: NextRequest) {
  const env = getServerEnv();
  const pendingCookies: PendingCookie[] = [];

  const supabase = createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: PendingCookie[]) {
          for (const cookie of cookiesToSet) {
            const idx = pendingCookies.findIndex((c) => c.name === cookie.name);
            if (idx >= 0) {
              pendingCookies[idx] = cookie;
            } else {
              pendingCookies.push(cookie);
            }
          }
        },
      },
    },
  );

  function applyCookies(response: NextResponse): NextResponse {
    for (const { name, value, options } of pendingCookies) {
      response.cookies.set(name, value, options);
    }
    return response;
  }

  return { supabase, applyCookies };
}
