import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/auth/confirm/route";

describe("GET /auth/confirm (scanner-safe HTML confirmation)", () => {
  it("renders a POST form without consuming token_hash and sets no-store + no-referrer", async () => {
    const req = new NextRequest(
      "http://localhost:3000/auth/confirm?token_hash=tok_12345&type=invite&next=/app/demo",
    );
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Content-Type")).toContain("text/html");

    const html = await res.text();
    expect(html).toContain('method="POST"');
    expect(html).toContain('action="/auth/confirm"');
    expect(html).toContain('name="token_hash" value="tok_12345"');
    expect(html).toContain('name="type" value="invite"');
    expect(html).toContain('name="next" value="/app/demo"');
    expect(html).toContain("Continue to Sign In");
  });

  it("escapes HTML special characters and drops unsafe next redirects", async () => {
    const xssHash = '"><script>alert(1)</script>';
    const req = new NextRequest(
      `http://localhost:3000/auth/confirm?token_hash=${encodeURIComponent(xssHash)}&type=magiclink&next=${encodeURIComponent("//evil.com")}`,
    );
    const res = await GET(req);
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("//evil.com");
  });

  it("returns 400 when token_hash or type is missing/invalid", async () => {
    const missing = await GET(new NextRequest("http://localhost:3000/auth/confirm"));
    expect(missing.status).toBe(400);

    const badType = await GET(
      new NextRequest("http://localhost:3000/auth/confirm?token_hash=abc&type=bogus"),
    );
    expect(badType.status).toBe(400);
  });
});
