// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("page and note citations in rendered text", () => {
  const cite = (id: string) =>
    id === "S1.p4" || id === "abc123" ? { number: 1, label: "The sill: Fourth." } : null;

  it("turns [S1.p4] and [^abc123] into numbered markers", () => {
    const html = renderMarkdown("It dries [S1.p4]. Kept.[^abc123]", cite);
    expect(html).toContain('href="nagi:cite/S1.p4"');
    expect(html).toContain('href="nagi:cite/abc123"');
    expect(html.match(/href="nagi:cite\//g)).toHaveLength(2);
  });

  it("leaves [S1.p4] inside code as the words that were written", () => {
    expect(renderMarkdown("`see [S1.p4]`", cite)).toContain("see [S1.p4]");
    expect(renderMarkdown("`see [S1.p4]`", cite)).not.toContain("nagi:cite/S1.p4");
  });
});
