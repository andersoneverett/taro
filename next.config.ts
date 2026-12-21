import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async headers() {
    const tokenPageHeaders = [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "no-store" },
    ];
    return [
      { source: "/m/:path*", headers: tokenPageHeaders },
      { source: "/unsubscribe/:path*", headers: tokenPageHeaders },
      { source: "/api/manage/:path*", headers: tokenPageHeaders },
    ];
  },
};

export default nextConfig;
