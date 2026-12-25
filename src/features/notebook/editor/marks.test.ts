// @vitest-environment jsdom
import { ensureSyntaxTree, forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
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
  // The first reading stops after 20 ms and goes on later, which a busy PC notices.
  forceParsing(view, doc.length, 10_000);
  return view;
}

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

  const lineTexts = (view: EditorView) =>
    [...view.contentDOM.querySelectorAll(".cm-line")].map((el) => el.textContent ?? "");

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

  it("hangs a list line by its mark, the same with and without the caret", () => {
    const view = mount("- one\n  - two\n1. three\nplain");
    const items = () =>
      [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map((el) => [
        el.classList.contains("nb-item") ? el.style.getPropertyValue("--in") : null,
        el.querySelector(".nb-bullet, .nb-mark")?.textContent ?? null,
      ]);
    expect(items()).toEqual([
      ["0", "•"],
      ["2", "•"],
      ["0", "1."],
      [null, null],
    ]);
    view.focus();
    view.dispatch({ selection: { anchor: 2 } });
    expect(items()[0]).toEqual(["0", "-"]);
  });
});
