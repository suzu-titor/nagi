// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileIn } from "./files";
import { MarkdownText } from "./MarkdownText";

afterEach(cleanup);

describe("file names in text", () => {
  it("recognises relative, Windows, line-numbered and anchored paths", () => {
    expect(fileIn("src/tide.ts:42")).toEqual({ path: "src/tide.ts", line: 42 });
    expect(fileIn("src/tide.ts:42:5")).toEqual({ path: "src/tide.ts", line: 42 });
    expect(fileIn("src/tide.ts#L18-L24")).toEqual({ path: "src/tide.ts", line: 18 });
    expect(fileIn("C:\\Projects\\tide\\src\\math.ts")).toEqual({
      path: "C:\\Projects\\tide\\src\\math.ts",
      line: null,
    });
    expect(fileIn("docker/Dockerfile")).toEqual({ path: "docker/Dockerfile", line: null });
  });

  it("ignores URLs, plain words and method calls", () => {
    expect(fileIn("https://example.com/a.ts")).toBeNull();
    expect(fileIn("obj.method()")).toBeNull();
    expect(fileIn("clamp")).toBeNull();
    expect(fileIn("src/folder/")).toBeNull();
  });
});

describe("Build markdown code blocks, tables and file links", () => {
  it("renders language badge, wrap toggle, copy button, syntax colours and table copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const source = [
      "```ts",
      "export function clamp(x: number) { return x; }",
      "```",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");

    const { container } = render(() => (
      <MarkdownText class="t" source={source} code onOpenUrl={() => {}} />
    ));

    expect(container.querySelector(".md-code-name")?.textContent).toBe("TypeScript");
    const block = container.querySelector(".md-code") as HTMLElement;
    const wrap = block.querySelector('[data-act="wrap"]') as HTMLButtonElement;
    const copy = block.querySelector('[data-act="copy"]') as HTMLButtonElement;
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    expect(block.hasAttribute("data-long")).toBe(false);

    fireEvent.click(wrap);
    expect(block.hasAttribute("data-long")).toBe(true);
    expect(wrap.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("clamp")));

    // Syntax highlighting loads asynchronously via dynamic import.
    await waitFor(() => expect(block.querySelector(".code-keyword")?.textContent).toBe("export"), {
      timeout: 6_000,
    });

    const tableCopy = container.querySelector(".md-sheet .md-act") as HTMLButtonElement;
    expect(tableCopy).toBeTruthy();
    fireEvent.click(tableCopy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("A\tB\n1\t2"));
  });

  it("opens file links on click and keyboard Enter, and keeps non-Build markdown untouched", () => {
    const opened: [string, number | null][] = [];
    const src = "See `src/math.ts:12` and [the test](test/math.test.ts#L4).";
    const { container, unmount } = render(() => (
      <MarkdownText
        class="t"
        source={src}
        code
        onOpenUrl={() => {}}
        onOpenFile={(path, line) => opened.push([path, line])}
      />
    ));

    const links = [...container.querySelectorAll<HTMLElement>(".md-file")];
    expect(links).toHaveLength(2);
    fireEvent.click(links[0] as HTMLElement);
    fireEvent.keyDown(links[1] as HTMLElement, { key: "Enter" });
    expect(opened).toEqual([
      ["src/math.ts", 12],
      ["test/math.test.ts", 4],
    ]);
    unmount();

    // Without `code` or `onOpenFile` (Browse / Research / Notebook), nothing changes.
    const plain = render(() => (
      <MarkdownText
        class="t"
        source={"```ts\nconst a = 1;\n```\nSee `src/math.ts:12`."}
        onOpenUrl={() => {}}
      />
    ));
    expect(plain.container.querySelector(".md-code")).toBeNull();
    expect(plain.container.querySelector(".md-file")).toBeNull();
  });
});
