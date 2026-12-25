// @vitest-environment jsdom
import { forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageSource } from "../../../lib/contracts";
import { marks } from "./marks";
import { type PageHost, pageData, setHost, setPageData, withSources } from "./state";
import { cellEnd } from "./tables";

const views: EditorView[] = [];
afterEach(() => {
  while (views.length) views.pop()?.destroy();
  document.body.innerHTML = "";
});

const TABLE = ["| Height | Window |", "|---|---|", "| 4.6 m | 90 **min** |", "| 4.0 m | 45 min |"];
const PAGE = ["Before", "", ...TABLE, "", "After"].join("\n");

function mount(doc: string): EditorView {
  const host = document.createElement("div");
  document.body.append(host);
  const state = EditorState.create({ doc, extensions: [pageData, marks] });
  const view = new EditorView({ parent: host, state });
  views.push(view);
  forceParsing(view, doc.length, 10_000);
  return view;
}
const table = (view: EditorView) => view.contentDOM.querySelector<HTMLElement>(".nb-table");
const cells = (view: EditorView) =>
  [...(table(view)?.querySelectorAll("th, td") ?? [])].map((c) => c.textContent);
const at = (view: EditorView, text: string) => view.state.doc.toString().indexOf(text);
const caret = (view: EditorView, text: string) =>
  view.dispatch({ selection: { anchor: at(view, text) } });
/** The editor hears of the keyboard a moment later. */
const focus = (view: EditorView) => {
  view.focus();
  return new Promise((done) => setTimeout(done, 30));
};
const source = (id: string): PageSource =>
  ({ id, title: "Harbour guide", url: "https://harbour.example/", excerpt: "" }) as PageSource;

describe("a table in a page", () => {
  it("shows as a table, and the Markdown stays as it is", () => {
    const view = mount(PAGE);
    expect(cells(view)).toEqual(["Height", "Window", "4.6 m", "90 min", "4.0 m", "45 min"]);
    expect(view.contentDOM.textContent).not.toContain("|");
    expect(view.state.doc.toString()).toBe(PAGE);
  });

  it("shows its Markdown while the caret is in it", async () => {
    const view = mount(PAGE);
    await focus(view);
    caret(view, "4.0 m");
    expect(table(view)).toBeNull();
    expect(view.contentDOM.textContent).toContain("| 4.0 m | 45 min |");
    caret(view, "After");
    expect(cells(view)).toHaveLength(6);
  });

  it("puts the caret into the cell that is clicked", async () => {
    const view = mount(PAGE);
    table(view)?.querySelectorAll("td")[1]?.click();
    expect(table(view)).toBeNull();
    expect(view.state.selection.main.head).toBe(at(view, "90 **min**") + "90 **min**".length);
    caret(view, "Before");
    table(view)?.querySelector("th")?.click();
    expect(view.state.selection.main.head).toBe(at(view, "Height") + "Height".length);
  });

  it("stays a table when a selection only goes across it", async () => {
    const view = mount(PAGE);
    await focus(view);
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    expect(table(view)).not.toBeNull();
    view.dispatch({ selection: { anchor: 0, head: at(view, "4.0 m") } });
    expect(table(view)).toBeNull();
  });

  it("does not move while the mouse button is down", async () => {
    const view = mount(PAGE);
    await focus(view);
    caret(view, "4.0 m");
    const mouse = (on: EventTarget, type: string) =>
      on.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 1 }));
    mouse(view.contentDOM, "mousedown");
    view.dispatch({ selection: { anchor: at(view, "After") }, userEvent: "select.pointer" });
    expect(table(view)).toBeNull();
    mouse(document, "mouseup");
    await vi.waitFor(() => expect(table(view)).not.toBeNull());
  });

  it("arrives as a table when Nagi puts it in, and opens with the next key", async () => {
    const view = mount("Before\n");
    await focus(view);
    const insert = TABLE.join("\n");
    const { length } = view.state.doc;
    view.dispatch({
      changes: { from: length, insert: `\n${insert}` },
      selection: { anchor: length + 1 + insert.length },
      annotations: withSources.of([]),
    });
    expect(cells(view)).toHaveLength(6);
    view.dispatch(view.state.replaceSelection("x"));
    expect(table(view)).toBeNull();
    expect(view.state.doc.toString().endsWith("| 4.0 m | 45 min |x")).toBe(true);
  });

  it("shows the same source numbers as the text, and opens them", () => {
    const view = mount("First.[^aaaaaa]\n\n| Rule |\n|---|\n| 90 min[^bbbbbb] |\n");
    const openSource = vi.fn();
    setHost(view, { openSource } as unknown as PageHost);
    const sources = [source("aaaaaa"), source("bbbbbb")];
    view.dispatch({
      effects: setPageData.of({ sources, titles: new Map(), active: null, named: false }),
    });
    const marker = table(view)?.querySelector<HTMLElement>(".md-cite");
    expect(marker?.textContent).toBe("2");
    marker?.click();
    expect(openSource).toHaveBeenCalledWith("bbbbbb", marker);
    expect(table(view)).not.toBeNull();
  });

  it("leaves a table in a quote, and lines that only look like one, as they are written", () => {
    const quoted = TABLE.map((line) => `> ${line}`).join("\n");
    expect(table(mount(quoted))).toBeNull();
    expect(table(mount("| not a table |\n| at all |"))).toBeNull();
    expect(table(mount(["```", ...TABLE, "```"].join("\n")))).toBeNull();
  });
});

describe("finding a cell in its line", () => {
  it.each([
    ["| a | b |", 0, 3],
    ["| a | b |", 1, 7],
    ["a | b", 0, 1],
    ["a | b", 1, 5],
    ["| a \\| c | b |", 0, 8],
    ["|  | b |", 0, 2],
    ["| a |", 3, 3],
  ])("%s, cell %i", (line, cell, end) => {
    expect(cellEnd(line, cell)).toBe(end);
  });
});
