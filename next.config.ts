import type { NextConfig } from "next";
import { API_FALLBACK_CSP } from "./src/lib/security/csp";

const GLOBAL_SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async headers() {
    const tokenPageHeaders = [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "no-store" },
    ];
    return [
      { source: "/:path*", headers: GLOBAL_SECURITY_HEADERS },
      {
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: API_FALLBACK_CSP }],
      },
      { source: "/m/:path*", headers: tokenPageHeaders },
      { source: "/h/:path*", headers: tokenPageHeaders },
      { source: "/unsubscribe/:path*", headers: tokenPageHeaders },
      { source: "/api/manage/:path*", headers: tokenPageHeaders },
    ];
  },
};

export default nextConfig;
