import { describe, expect, it } from "vitest";
import { renderSanitizedMarkdown } from "@/lib/markdown";

describe("renderSanitizedMarkdown", () => {
  it("strips raw HTML (<script>, <img>, <iframe>) completely", async () => {
    const html = await renderSanitizedMarkdown(
      'Hello **world**!\n\n<script>alert("xss")</script>\n\n<img src="x" onerror="alert(1)" />\n\n<iframe src="https://evil.example"></iframe>',
    );
    expect(html).toContain("<strong>world</strong>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<iframe");
  });

  it("allows only https: and mailto: links with rel='noopener noreferrer'", async () => {
    const html = await renderSanitizedMarkdown(
      [
        "[Secure](https://example.org/info)",
        "[Email](mailto:help@example.org)",
        "[BadJS](javascript:alert(1))",
        "[BadHTTP](http://example.org/insecure)",
        "[BadData](data:text/html,<script>alert(1)</script>)",
      ].join("\n\n"),
    );

    expect(html).toContain('href="https://example.org/info"');
    expect(html).toContain('href="mailto:help@example.org"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("http://example.org/insecure");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain("BadJS");
    expect(html).toContain("BadHTTP");
  });
});
