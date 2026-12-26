// @vitest-environment jsdom
import { fireEvent, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "../test-backend";

vi.mock("../../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { session, setSession } from "../../../lib/app-state";
import type { Note } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { cards } from "../cards";
import { longDay } from "../linked";
import { doc, editor, ids, showPane } from "../test-pane";
import { best } from "./complete";
import { press, show, type } from "./test-editor";

prepareDom();
beforeEach(() => vi.mocked(call).mockReset());

async function start(body: string, more: (b: string, c: string) => Note[] = () => []) {
  const { b, c, p } = ids();
  const books = [notebook(b, "w1", "Tides"), notebook(c, "w1", "Lights")];
  const notes = [page(p, body, { notebookId: b, title: "Here" }), ...more(b, c)];
  const { native } = showPane(books, notes, { book: b, note: p });
  const view = await editor();
  await waitFor(() => expect(cards.map((x) => x.id).sort()).toEqual(notes.map((n) => n.id).sort()));
  view.focus();
  view.dispatch({ selection: { anchor: body.length } });
  return { native, view, b, c, p };
}
const rows = () => [...document.querySelectorAll<HTMLElement>(".nb-menu [role=option]")];
const labels = () => rows().map((r) => r.querySelector(".cm-completionLabel")?.textContent);
const offered = (wanted: string[]) => waitFor(() => expect(labels()).toEqual(wanted));
const closed = () => waitFor(() => expect(rows()).toEqual([]));

describe("the best matches", () => {
  it("come first: the title, its start, a word, a part, all the words", () => {
    const all = ["Later tide", "Stidely", "Tide", "The day it turned", "Tide tables", "Élan"];
    expect(best(all, "tide", (t) => t)).toEqual(["Tide", "Tide tables", "Later tide", "Stidely"]);
    expect(best(all, "turned day", (t) => t)).toEqual(["The day it turned"]);
    expect(best(all, "elan", (t) => t)).toEqual(["Élan"]);
    expect(best(all, "", (t) => t)).toEqual(all);
  });
});

describe("[[", () => {
  const others = (b: string, c: string) => [
    page(`${c}1`, "", { notebookId: c, title: "Harbour lights" }),
    page(`${b}2`, "", { notebookId: b, title: "The harbour" }),
    page(`${b}3`, "", { notebookId: b, title: "Rounding" }),
  ];

  it("offers this notebook first, follows what is typed, and puts the link in with Enter", async () => {
    const { view, c } = await start("See ", others);
    type(view, "[[");
    await offered(["The harbour", "Rounding", "Harbour lights"]);
    expect(rows()[2]?.textContent).toContain("Lights");
    type(view, "harb");
    await offered(["Harbour lights", "The harbour", "New page “harb”"]);
    press(view, "Enter");
    expect(show(view)).toBe(`See [Harbour lights](nagi:note/${c}1)|`);
    await closed();
    expect(press(view, "Ctrl+z")).toBe("See [[harb|");
  });

  it("makes a page and leaves a link to it, while the person writes on", async () => {
    const { native, view, p, b } = await start("See ");
    const release = native.hold("note_create");
    type(view, "[[Low water");
    await offered(["New page “Low water”"]);
    press(view, "Enter");
    type(view, " now");
    expect(doc()).toBe("See [[Low water now");
    release();
    await waitFor(() => expect(doc()).toMatch(/^See \[Low water\]\(nagi:note\/new-\d+\) now$/));
    expect(session.openNoteId).toBe(p);
    expect(native.called("note_create")[0]).toMatchObject({ title: "Low water", notebookId: b });
  });

  it("keeps what was typed when the page cannot be made", async () => {
    const { native, view } = await start("");
    native.failing.add("note_create");
    type(view, "[[Low water");
    await offered(["New page “Low water”"]);
    press(view, "Enter");
    await waitFor(() => expect(document.body.textContent).toContain("The disk is full."));
    expect(show(view)).toBe("[[Low water|");
  });

  it("becomes a link when a title is typed to its end", async () => {
    const { view, b } = await start("", others);
    expect(type(view, "[[rounding]]")).toBe(`[Rounding](nagi:note/${b}3)|`);
    expect(type(view, " [[Nowhere]]")).toContain("[[Nowhere]]|");
    await closed();
  });

  it("keeps the words someone chose, and says what the page is called where there are none", async () => {
    const { view, b } = await start("", others);
    const id = `nagi:note/${b}3`;
    const body = `It comes [later](${id}) every day, see [](${id}).`;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } });
    await waitFor(() =>
      expect(view.contentDOM.textContent).toBe("It comes later every day, see Rounding."),
    );
  });

  it("is left alone in code, and shows at most fifty pages", async () => {
    const many = (b: string) =>
      Array.from({ length: 60 }, (_, n) => page(`${b}-${n}`, "", { notebookId: b }));
    const { view } = await start("```\n", many);
    type(view, "if [[ -f x");
    await new Promise((done) => setTimeout(done, 50));
    expect(rows()).toEqual([]);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
    type(view, "[[");
    await waitFor(() => expect(rows()).toHaveLength(50));
  });
});

describe("@", () => {
  it("names sources and pages, and Enter goes on writing when there is nothing", async () => {
    const { b, c, p } = ids();
    const cited = page(p, "Said ", { notebookId: b, sources: [source("aaaaaa")] });
    const other = page(`${b}2`, "", { notebookId: b, title: "Page two" });
    showPane([notebook(b), notebook(c)], [cited, other], { book: b, note: p });
    const view = await editor();
    await waitFor(() => expect(cards).toHaveLength(2));
    view.focus();
    view.dispatch({ selection: { anchor: 5 } });
    type(view, "@pa");
    await offered(["Page aaaaaa", "Page two", "New page “pa”"]);
    press(view, "Enter");
    expect(show(view)).toBe("Said[^aaaaaa]|");
    type(view, " @bob");
    await offered(["Nothing called “bob”", "New page “bob”"]);
    expect(press(view, "Enter")).toBe("Said[^aaaaaa] @bob\n|");
  });
});

describe("#", () => {
  const tagged = (b: string) => [
    page(`${b}2`, "#sea/harbour #seaside", { notebookId: b }),
    page(`${b}3`, "#sea/harbour", { notebookId: b }),
  ];

  it("offers tags that exist, and never makes a longer one of what was typed", async () => {
    const { view } = await start("On ", tagged);
    type(view, "#sea");
    await offered(["#sea", "#sea/harbour", "#seaside"]);
    expect(rows()[0]?.textContent).toContain("New tag");
    expect(press(view, "Enter")).toBe("On #sea\n|");
    await closed();
    type(view, "#sea");
    await offered(["#sea", "#sea/harbour", "#seaside"]);
    expect(press(view, "ArrowDown", "Enter")).toBe("On #sea\n#sea/harbour|");
  });

  it("stays away from headings, numbers and tags that nothing else starts with", async () => {
    const { view } = await start("", tagged);
    for (const text of ["#", "# sea", "\n#12", "\nIn #seaside"]) {
      type(view, text);
      await new Promise((done) => setTimeout(done, 30));
      expect(rows()).toEqual([]);
    }
  });
});

describe("/", () => {
  const pick = async (view: Awaited<ReturnType<typeof editor>>, typed: string, label: string) => {
    type(view, typed);
    await waitFor(() => expect(labels()[0]).toBe(label));
    return press(view, "Enter");
  };

  it("has what can be asked first, then what can be written, then the templates", async () => {
    const { native, view, b } = await start("", (b) => [
      page(`${b}2`, "## {{title}}\n\n- [ ] Read", { notebookId: b, title: "Station visit" }),
    ]);
    await native.call("note_set_template", { workspaceId: "w1", id: `${b}2`, template: true });
    const { loadCards } = await import("../cards");
    await loadCards("w1");
    type(view, "/");
    await offered([
      ...["Ask Nagi", "Summarize this page", "Draft a brief"],
      ...["Heading", "Small heading", "List", "Numbered list", "Checklist", "Quote", "Callout"],
      ...["Toggle", "Table", "Code", "Divider", "Link to a page", "Today's date"],
      "Station visit",
    ]);
    type(view, "stat");
    await offered(["Station visit"]);
    press(view, "Enter");
    await waitFor(() => expect(show(view)).toBe("## Here\n\n- [ ] Read|"));
  });

  it("writes each block where it belongs", async () => {
    const { view } = await start("");
    const fresh = (text: string) =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: text.length },
      });
    expect(await pick(view, "/h", "Heading")).toBe("## |");
    fresh("");
    expect(await pick(view, "/todo", "Checklist")).toBe("- [ ] |");
    fresh("Words\n");
    expect(await pick(view, "/div", "Divider")).toBe("Words\n\n---\n|");
    fresh("Words\n");
    expect(await pick(view, "/table", "Table")).toBe(
      "Words\n\n| <Column> | Column |\n| --- | --- |\n|  |  |",
    );
    fresh("");
    expect(await pick(view, "/code", "Code")).toBe("```\n|\n```");
    fresh("");
    expect(await pick(view, "/warn", "Warning")).toBe("> [!warning] \n> |");
    fresh("");
    expect(await pick(view, "/tog", "Toggle")).toBe("> [!toggle]+ |\n> ");
    fresh("> [!toggle]+ Why\n> ");
    expect(await pick(view, "/num", "Numbered list")).toBe("> [!toggle]+ Why\n> 1. |");
    fresh("");
    expect(await pick(view, "/today", "Today's date")).toBe(`${longDay()}|`);
  });

  it("goes on with the pages after Link to a page", async () => {
    const { view, b } = await start("", (b) => [
      page(`${b}2`, "", { notebookId: b, title: "Two" }),
    ]);
    expect(await pick(view, "/link", "Link to a page")).toBe("[[|");
    await offered(["Two"]);
    expect(press(view, "Enter")).toBe(`[Two](nagi:note/${b}2)|`);
  });

  it("sends nothing when a word only happens to be in the name of an action", async () => {
    const { native, view } = await start("");
    type(view, "/th");
    await new Promise((done) => setTimeout(done, 30));
    press(view, "Enter");
    expect(native.called("ask_start")).toEqual([]);
  });
});

it("offers the menus to the keyboard only while they are open", async () => {
  const { view } = await start("");
  type(view, "/");
  await waitFor(() => expect(rows().length).toBeGreaterThan(3));
  fireEvent.keyDown(view.contentDOM, { key: "Escape", keyCode: 27 });
  await closed();
  expect(press(view, "Enter")).toBe("/\n|");
  setSession({ openNoteId: null });
});
