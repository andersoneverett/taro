export const API_FALLBACK_CSP = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function getSupabaseOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }
  try {
    return new URL(rawUrl.trim()).origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(
  nonce: string,
  options?: { isDev?: boolean; supabaseUrl?: string },
): string {
  const isDev = options?.isDev ?? process.env.NODE_ENV !== "production";
  const supabaseOrigin = getSupabaseOrigin(
    options?.supabaseUrl ?? process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
  const scriptSrc = isDev
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' https://challenges.cloudflare.com`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com`;

  const imgSrcParts = ["'self'", "data:", "https:"];
  if (supabaseOrigin && !imgSrcParts.includes(supabaseOrigin)) {
    imgSrcParts.push(supabaseOrigin);
  }

  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrcParts.join(" ")}`,
    "font-src 'self' data:",
    `connect-src 'self' https://challenges.cloudflare.com https://*.supabase.co wss://*.supabase.co${supabaseOrigin ? ` ${supabaseOrigin}` : ""}`,
    "frame-src https://challenges.cloudflare.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];

  if (!isDev) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}
