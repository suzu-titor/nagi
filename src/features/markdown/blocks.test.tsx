// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "./MarkdownText";
import { renderMarkdown, taskPlaces } from "./markdown";

afterEach(cleanup);

const dom = (source: string, look = {}) => {
  const el = document.createElement("div");
  el.innerHTML = renderMarkdown(source, undefined, look);
  return el;
};

describe("tasks", () => {
  it("are boxes, also numbered, inside others and in a quote", () => {
    const el = dom("- [x] One\n  - [ ] Two\n- Three\n\n1. [ ] Four\n\n> - [X] Five");
    const all = [...el.querySelectorAll(".md-box")];
    expect(all.map((b) => b.getAttribute("aria-label"))).toEqual([
      ...["Done", "To do", "To do", "Done"],
    ]);
    expect(all.every((b) => b.getAttribute("role") === "img")).toBe(true);
    expect(el.textContent).not.toContain("[");
    expect(el.querySelectorAll(".md-task")).toHaveLength(4);
  });

  it("are what the editor takes for one, and nothing else", () => {
    expect(dom("[ ] a\n\n- [ ]b\n- [y] c\n- `[ ] d`\n- text [ ] e").querySelector(".md-box")).toBe(
      null,
    );
  });

  it("say where they are in the text, whatever its line breaks", () => {
    const text = "Up\r\n\r\n- [ ] One\r\n  - [x] Two\r\n\r\n> 1. [ ] Three";
    expect(taskPlaces(text).map((at) => text.slice(at - 1, at + 6))).toEqual([
      ...["[ ] One", "[x] Two", "[ ] Thr"],
    ]);
  });
});

describe("callouts", () => {
  it("have a kind and a title, or the name of the kind", () => {
    const el = dom("> [!tip] Look *here*\n> One\n>\n> Two\n\n> [!abstract]\n> a\n\n> A quote");
    const [tip, other] = el.querySelectorAll("div.md-callout");
    expect(tip?.className).toBe("md-callout md-kind-tip");
    expect(tip?.querySelector(".md-callout-title")?.innerHTML).toContain("Look <em>here</em>");
    expect([...(tip?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual([
      ...["Look here", "One", "Two"],
    ]);
    expect(other?.className).toContain("md-kind-note");
    expect(other?.querySelector(".md-callout-title")?.textContent).toBe("Abstract");
    expect(el.querySelectorAll("blockquote")).toHaveLength(1);
  });

  it("fold as the text says", () => {
    const el = dom("> [!toggle]- Why\n> a\n\n> [!toggle] How\n> b\n\n> [!tip]+ Tip\n> - c");
    expect([...el.querySelectorAll("details")].map((d) => d.open)).toEqual([false, true, true]);
    expect([...el.querySelectorAll("summary")].map((s) => s.textContent)).toEqual([
      ...["Why", "How", "Tip"],
    ]);
  });

  it("can be inside one another", () => {
    const el = dom("> [!tip] Out\n> > [!warning]- In\n> > a\n>\n> b");
    expect(el.querySelector(".md-kind-tip > details.md-kind-warning")).toBeTruthy();
    expect(el.querySelector(".md-kind-tip")?.lastElementChild?.textContent).toBe("b");
  });
});

describe("names", () => {
  it("draws tags where they can be chosen, not in code, links or numbers", () => {
    const text = "#one and (#two/three) no#t #12 `#code` [#in](https://a.example) # x";
    const all = [...dom(text, { tags: true }).querySelectorAll(".md-tag")];
    expect(all.map((t) => t.textContent)).toEqual(["#one", "#two/three"]);
    expect(dom(text).querySelector(".md-tag")).toBe(null);
  });

  it("says what a page is called now, or the words that were chosen", () => {
    const titleOf = (id: string) => (id === "a1" ? "<b>Moon</b> *new*" : undefined);
    const el = dom(
      '[Sun](nagi:note/a1) [comes *later*](nagi:note/a1 "own") [Gone](nagi:note/b2) [](nagi:note/b2)',
      { titleOf },
    );
    const all = [...el.querySelectorAll("a")];
    expect(all.map((a) => a.innerHTML)).toEqual([
      ...["&lt;b&gt;Moon&lt;/b&gt; *new*", "comes <em>later</em>", "Gone", "Untitled"],
    ]);
    expect(all.every((a) => !a.title)).toBe(true);
  });
});

describe("a hostile page", () => {
  const ATTACKS = [
    '> [!tip"onclick="alert(1)] x',
    "> [!tip] <img src=x onerror=alert(1)>",
    "> [!toggle]- <script>alert(1)</script>\n> <iframe src=//evil.example>",
    "> [!<svg/onload=alert(1)>]\n> a",
    '- [ ] "><img src=x onerror=alert(1)>',
    "- [ ] <input autofocus onfocus=alert(1)>",
    '- [ ] [a" onfocus="alert(1)](javascript:alert(1))',
    '#tag"onmouseover="alert(1)',
    "#<img/src=x/onerror=alert(1)>",
    "[x](nagi:tag/sea) [y](nagi:task/1) [z](nagi:note/../../x)",
    '<details open ontoggle="alert(1)"><summary>x</summary></details>',
    '<span class="md-box" role="checkbox" tabindex="0">x</span>',
    '<span class="md-tag" onclick="alert(1)">#x</span>',
    "> [!note] a\n> </div></details><style>*{display:none}</style>",
    "> [!note] [t](data:text/html,<script>alert(1)</script>)",
    "[](nagi:note/a1) [](javascript:alert(1))",
  ];

  it.each(ATTACKS)("gets nothing through with %s", (attack) => {
    const title = '"><img src=x onerror=alert(1)>';
    const el = dom(attack, { tags: true, ticks: true, titleOf: () => title });
    expect(el.querySelector("img, script, iframe, svg, input, style, object, form")).toBe(null);
    for (const node of el.querySelectorAll("*")) {
      for (const { name, value } of node.attributes) {
        expect(name).not.toMatch(/^on|^style$|^src/);
        if (name === "href")
          expect(value).toMatch(/^(?:https?:|mailto:|nagi:(?:note|cite)\/[\w.-]+$)/);
      }
    }
  });

  it("cannot make a box or a tag of its own that would be pressed", () => {
    const text = '<span class="md-box" role="checkbox">x</span> <span class="md-tag">#x</span>';
    const onTick = vi.fn();
    const onOpenTag = vi.fn();
    const { container } = render(() => (
      <MarkdownText
        class="t"
        source={text}
        onTick={onTick}
        onOpenTag={onOpenTag}
        onOpenUrl={() => {}}
      />
    ));
    expect(container.querySelector(".md-box, .md-tag")).toBe(null);
  });

  it("stays quick with a very deep or long one", () => {
    const started = performance.now();
    renderMarkdown("> ".repeat(2_000) + "[!tip] a");
    renderMarkdown("- ".repeat(2_000) + "[ ] a");
    renderMarkdown("> [!toggle]- a\n> b\n\n".repeat(2_000));
    renderMarkdown("#a".repeat(20_000), undefined, { tags: true });
    expect(performance.now() - started).toBeLessThan(4_000);
  });
});

describe("the reading view", () => {
  it("ticks a task, and keeps the keyboard and what was opened", () => {
    const [text, setText] = createSignal("> [!toggle]- Why\n> a\n\n- [ ] One\n- [ ] Two");
    const { container } = render(() => (
      <MarkdownText
        class="t"
        source={text()}
        onOpenUrl={() => {}}
        onTick={(at) => setText((t) => `${t.slice(0, at)}x${t.slice(at + 1)}`)}
      />
    ));
    const boxes = () => [...container.querySelectorAll<HTMLElement>(".md-box")];
    (container.querySelector("details") as HTMLDetailsElement).open = true;
    boxes()[1]?.focus();
    fireEvent.keyDown(boxes()[1] as HTMLElement, { key: " " });
    expect(text()).toContain("- [ ] One\n- [x] Two");
    expect(boxes().map((b) => b.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(boxes()[1]?.getAttribute("aria-label")).toBe("Two");
    expect(document.activeElement).toBe(boxes()[1]);
    expect(container.querySelector("details")?.open).toBe(true);
    fireEvent.click(boxes()[0] as HTMLElement);
    expect(text()).toContain("- [x] One");
  });

  it("opens a tag and a page with a click or a key", () => {
    const seen: string[] = [];
    const { container } = render(() => (
      <MarkdownText
        class="t"
        source="#sea [a](nagi:note/n1)"
        onOpenUrl={() => {}}
        onOpenTag={(name) => seen.push(name)}
        onOpenNote={(id) => seen.push(id)}
      />
    ));
    fireEvent.keyDown(container.querySelector(".md-tag") as Element, { key: "Enter" });
    fireEvent.click(container.querySelector("a") as Element);
    expect(seen).toEqual(["sea", "n1"]);
  });
});
