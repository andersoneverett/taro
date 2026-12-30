import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, generateCspNonce } from "@/lib/security/csp";
import { resolveSubdomainRoute } from "@/lib/security/subdomain";

// Note: "/admin" is intentionally excluded so unauthenticated /admin requests
// reach AdminPage and return a uniform stealth 404 (never leaking /login?next=/admin).
const PROTECTED_PREFIXES = ["/app", "/mfa"];
const AUTH_REFRESH_PREFIXES = ["/app", "/admin", "/mfa", "/login", "/auth", "/me"];

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export async function proxy(request: NextRequest) {
  const nonce = generateCspNonce();
  const csp = buildContentSecurityPolicy(nonce);

  const pathname = request.nextUrl.pathname;
  const search = request.nextUrl.search;

  const subDecision = resolveSubdomainRoute(
    request.headers.get("host"),
    pathname,
    search,
    process.env.APP_BASE_URL,
  );

  if (subDecision.kind === "invalid_host") {
    return new NextResponse("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (subDecision.kind === "not_found") {
    return new NextResponse("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (subDecision.kind === "redirect_primary") {
    const redirectRes = NextResponse.redirect(subDecision.url, 307);
    redirectRes.headers.set("Content-Security-Policy", csp);
    return redirectRes;
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  if (subDecision.kind === "rewrite") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = subDecision.pathname;
    const response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  }

  if (subDecision.kind === "passthrough_public_api") {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  }

  // API routes on primary host skip page auth-refresh middleware.
  if (pathname.startsWith("/api/")) {
    return NextResponse.next({
      request: { headers: requestHeaders },
    });
  }

  const needsAuthRefresh = matchesPrefix(pathname, AUTH_REFRESH_PREFIXES);
  if (!needsAuthRefresh) {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  }

  let response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(
        cookiesToSet: Array<{
          name: string;
          value: string;
          options: CookieOptions;
        }>,
      ) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({
          request: { headers: requestHeaders },
        });
        for (const { name, value, options } of cookiesToSet) {
          // Enforce strictly host-only cookies (never set wildcard Domain).
          const hostOnlyOptions: CookieOptions = { ...options };
          delete hostOnlyOptions.domain;
          response.cookies.set(name, value, hostOnlyOptions);
        }
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && matchesPrefix(pathname, PROTECTED_PREFIXES)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    const redirectResponse = NextResponse.redirect(loginUrl);
    redirectResponse.headers.set("Content-Security-Policy", csp);
    return redirectResponse;
  }

  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|site\\.webmanifest|brand/|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
