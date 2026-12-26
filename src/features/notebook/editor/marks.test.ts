// @vitest-environment jsdom
import { ensureSyntaxTree, forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { marks } from "./marks";
import { pageData } from "./state";

const views: EditorView[] = [];
afterEach(() => {
  while (views.length) views.pop()?.destroy();
  document.body.innerHTML = "";
});

function mount(doc: string): EditorView {
  const host = document.createElement("div");
  document.body.append(host);
  const view = new EditorView({
    parent: host,
    state: EditorState.create({ doc, extensions: [pageData, marks] }),
  });
  views.push(view);
  // The first reading has a time limit, and a busy computer goes past it.
  forceParsing(view, doc.length, 10_000);
  return view;
}

const lineTexts = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-line")].map((el) => el.textContent ?? "");

describe("reading Markdown", () => {
  const paragraphs = (doc: string) => {
    const state = EditorState.create({ doc, extensions: marks });
    const top = ensureSyntaxTree(state, doc.length, 10_000)?.topNode;
    return (top?.getChildren("Paragraph") ?? []).map((p) => p.to - p.from);
  };

  it("takes a paragraph without an end in parts, so a key never reads all of it again", () => {
    const log = Array.from({ length: 1_000 }, (_, n) => `Line ${n} of a **pasted** log.`);
    expect(Math.max(...paragraphs(log.join("\n")))).toBeLessThan(2_100);
  });

  it("leaves a usual paragraph whole", () => {
    expect(paragraphs(`${"Words. ".repeat(200)}\nMore.\n\nNext.`)).toHaveLength(2);
  });
});

describe("quiet Markdown marks", () => {
  const SAMPLE = [
    "## Crossing the sill",
    "- **Draught over 1.2 m:** wait for 4.6 m",
    "> Believe the pier gauge",
    "1. Check `tide.csv` first",
  ].join("\n");

  it("hides heading hashes, bold marks, quote marks and shows bullets when unfocused without changing the Markdown", () => {
    const view = mount(SAMPLE);
    expect(lineTexts(view)).toEqual([
      "Crossing the sill",
      "• Draught over 1.2 m: wait for 4.6 m",
      "Believe the pier gauge",
      "1. Check tide.csv first",
    ]);
    expect(view.contentDOM.querySelector(".nb-bullet")?.textContent).toBe("•");
    expect(view.state.doc.toString()).toBe(SAMPLE);
  });

  it("reveals marks only on the line with the caret and hides them again when the caret moves", () => {
    const view = mount(SAMPLE);
    view.focus();
    const second = view.state.doc.line(2);
    view.dispatch({ selection: { anchor: second.from + 4 } });
    expect(lineTexts(view)).toEqual([
      "Crossing the sill",
      "- **Draught over 1.2 m:** wait for 4.6 m",
      "Believe the pier gauge",
      "1. Check tide.csv first",
    ]);

    const first = view.state.doc.line(1);
    view.dispatch({ selection: { anchor: first.from + 3 } });
    expect(lineTexts(view)).toEqual([
      "## Crossing the sill",
      "• Draught over 1.2 m: wait for 4.6 m",
      "Believe the pier gauge",
      "1. Check tide.csv first",
    ]);
    expect(view.state.doc.toString()).toBe(SAMPLE);
  });
});

describe("stars and underscores that belong to the words", () => {
  it.each([
    ["2*3*4 = 24", "2*3*4 = 24"],
    ["*2*3", "*2*3"],
    ["a * b * c", "a * b * c"],
    ["snake_case_word", "snake_case_word"],
    ["very *old* bridge", "very old bridge"],
    ["古い*橋*です", "古い橋です"],
    ["half**way** there", "halfway there"],
  ])("shows %s as %s", (written, shown) => {
    expect(lineTexts(mount(written))).toEqual([shown]);
  });
});

describe("clicking a line with hidden marks", () => {
  const second = (view: EditorView) =>
    view.contentDOM.querySelectorAll(".cm-line")[1]?.textContent ?? "";
  // Not the main button: this test places the caret itself, as it has no layout to click on.
  const mouse = (at: EventTarget, type: string) =>
    at.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 1 }));

  it("moves no text while the button is down or a second click may come", () => {
    vi.useFakeTimers();
    try {
      const view = mount("Words\n**Bold** and more");
      view.focus();
      mouse(view.contentDOM, "mousedown");
      view.dispatch({ selection: { anchor: 16 } });
      expect(second(view)).toBe("Bold and more");
      mouse(document, "mouseup");
      expect(second(view)).toBe("Bold and more");
      vi.advanceTimersByTime(1_000);
      expect(second(view)).toBe("**Bold** and more");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the marks at once when a key changes the line", () => {
    const view = mount("Words\n**Bold** and more");
    view.focus();
    mouse(view.contentDOM, "mousedown");
    view.dispatch({ selection: { anchor: 15 } });
    view.dispatch(view.state.replaceSelection("x"));
    expect(second(view)).toBe("**Bold** xand more");
  });
});

describe("a list whose items take more than one line", () => {
  /** What an item's lines have in common: where its text starts, and the room before it. */
  const layout = (view: EditorView) =>
    [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map((line) => ({
      text: line.textContent,
      hang: line.style.getPropertyValue("--hang"),
      marker: line.querySelector<HTMLElement>(".nb-list-mark")?.style.minWidth ?? "",
      gaps: line.querySelectorAll(".nb-list-gap").length,
    }));

  it("starts every line of an item under its text, deeper for an item inside another", () => {
    const view = mount(["- One", "  - Two", "", "10. Ten", "    More of ten", "Plain"].join("\n"));
    expect(layout(view)).toEqual([
      { text: "• One", hang: "1em", marker: "0.5em", gaps: 1 },
      { text: "  • Two", hang: "2em", marker: "0.5em", gaps: 3 },
      { text: "", hang: "", marker: "", gaps: 0 },
      { text: "10. Ten", hang: "2em", marker: "1.5em", gaps: 1 },
      { text: "    More of ten", hang: "2em", marker: "", gaps: 4 },
      { text: "Plain", hang: "", marker: "", gaps: 0 },
    ]);
  });

  it("keeps the text in its place when the caret brings the dash back", () => {
    const view = mount("- One\n  - Two\n\nPlain");
    const before = layout(view);
    // The dot is inside the same box that the dash gets.
    expect(view.contentDOM.querySelectorAll(".nb-list-mark > .nb-bullet")).toHaveLength(2);
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    const after = layout(view);
    expect(after[1]?.text).toBe("  - Two");
    expect(after.map(({ text, ...place }) => place)).toEqual(
      before.map(({ text, ...place }) => place),
    );
  });

  it("counts a tab and a quote mark as Markdown does", () => {
    const view = mount("- One\n\t- Tabbed\n\n> - Quoted\n\n- - Twice");
    const [, tabbed, , quoted, , twice] = layout(view);
    expect(tabbed).toMatchObject({ hang: "3em", gaps: 1 });
    expect(view.contentDOM.querySelector<HTMLElement>(".nb-list-tab")?.style.tabSize).toBe("2em");
    expect(quoted).toMatchObject({ text: "• Quoted", hang: "1em" });
    expect(twice).toMatchObject({ text: "• • Twice", hang: "2em" });
  });

  it("leaves a dash that is not a list, and code inside an item, alone", () => {
    const view = mount("-5 degrees\n\n---\n\n1. Run\n\n   ```\n   - not a list\n   ```");
    const all = layout(view);
    expect(all[0]?.hang).toBe("");
    expect(all[2]).toMatchObject({ text: "", hang: "" });
    expect(view.contentDOM.querySelectorAll(".nb-divider")).toHaveLength(1);
    expect(all[7]).toMatchObject({ text: "   - not a list", hang: "", marker: "" });
  });
});
