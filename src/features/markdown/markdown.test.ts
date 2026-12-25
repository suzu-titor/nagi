// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders ordinary Markdown", () => {
    const html = renderMarkdown("# Title\n\nA **bold** word.");
    expect(html).toContain("<h1>");
    expect(html).toContain("<strong>bold</strong>");
  });

  it("puts a table in a box it can scroll in", () => {
    const html = renderMarkdown("| A | B |\n|---|---|\n| 1 | 2 |");
    expect(html).toMatch(/^<div class="md-table"><table>[\s\S]*<\/table><\/div>\s*$/);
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

describe("citations", () => {
  const cite = (id: string) =>
    id === "S1.p2" || id === "abc123" ? { number: 1, label: 'A "quoted" <b>title</b>' } : null;

  it("turns ids that exist into markers and names the ones that do not", () => {
    const html = renderMarkdown("It closes [S1.p2, S9.p9]. Noted.[^abc123]", cite);
    expect(html.match(/href="nagi:cite\//g)).toHaveLength(2);
    expect(html).toContain("source missing");
    expect(html).not.toContain("<b>title");
  });

  it("leaves citations in code alone", () => {
    expect(renderMarkdown("`a[S1.p2]`", cite)).toContain("a[S1.p2]");
  });

  it("only allows Nagi's own two kinds of inner link", () => {
    const html = renderMarkdown("[a](nagi:note/123) [b](nagi:run/123) [c](nagi:cite/../x)");
    expect(html).toContain('href="nagi:note/123"');
    expect(html).not.toContain('href="nagi:run');
    expect(html).not.toContain('href="nagi:cite/..');
  });
});
