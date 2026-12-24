// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders ordinary Markdown", () => {
    const html = renderMarkdown("# Title\n\nA **bold** word.");
    expect(html).toContain("<h1>");
    expect(html).toContain("<strong>bold</strong>");
  });

  it("strips XSS payloads and unsafe URLs", () => {
    const html = renderMarkdown(
      [
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(1)>",
        "[click](javascript:alert(1))",
        "[data](data:text/html,hi)",
        "![remote](https://evil.example/x.png)",
        "[ok](https://example.com/page)",
      ].join("\n\n"),
    );
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html.toLowerCase()).not.toContain("<img");
    expect(html.toLowerCase()).not.toMatch(/href\s*=\s*["']?\s*javascript:/);
    expect(html.toLowerCase()).not.toMatch(/href\s*=\s*["']?\s*data:/);
    expect(html).not.toContain("https://evil.example/x.png");
    expect(html).toContain("https://example.com/page");
    expect(html).toContain("remote");
  });
});
