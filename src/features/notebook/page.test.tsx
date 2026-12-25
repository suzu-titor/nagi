// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backend, notebook, page, prepareDom, project, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => "C:\\Pages") }));

import { createSignal } from "solid-js";
import { session, setSession, setWorkspace } from "../../lib/app-state";
import type { Notebook as Book, Note } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { MenuHost, ToastHost } from "../../ui";
import { liveEditor } from "./editor/PageEditor";
import { Notebook } from "./Notebook";

prepareDom();

function show(books: Book[], notes: Note[], open: { book?: string; note?: string } = {}) {
  const native = backend(books, notes);
  vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
  setWorkspace(project("w1"));
  setSession({ openNotebookId: open.book ?? null, openNoteId: open.note ?? null });
  const [id, setId] = createSignal("w1");
  const opened: string[] = [];
  render(() => (
    <>
      <Notebook
        workspaceId={id()}
        full={true}
        onFull={() => {}}
        onOpenUrl={(url) => opened.push(url)}
        onBuild={() => {}}
      />
      <MenuHost />
      <ToastHost />
    </>
  ));
  return { native, opened, setProject: setId };
}

const text = async () => {
  await screen.findByRole("textbox", { name: "Page text" });
  const view = liveEditor();
  if (!view) throw new Error("The editor did not open.");
  return view;
};
const type = async (at: number, insert: string) =>
  (await text()).dispatch({ changes: { from: at, insert }, userEvent: "input.type" });

let books = 0;
/** Pages are remembered for the whole session, so each test has its own. */
const ids = () => {
  books += 1;
  return { b: `book${books}`, n: `note${books}`, m: `other${books}` };
};

describe("the notebook", () => {
  beforeEach(() => vi.mocked(call).mockReset());

  it("invites a first notebook when there is none, and makes up nothing", async () => {
    const { native } = show([], []);
    expect(await screen.findByText("Make your first notebook")).toBeTruthy();
    expect(native.called("notebook_create")).toEqual([]);
    expect(native.called("note_create")).toEqual([]);
  });

  it("says what to do in a notebook without pages, and starts one", async () => {
    const { b } = ids();
    show([notebook(b)], [], { book: b });
    await screen.findByText("This notebook has no pages yet");
    fireEvent.click(screen.getAllByRole("button", { name: "New page" })[0] as HTMLElement);
    const title = await screen.findByRole("textbox", { name: "Page title" });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it("opens the page from last time, or else the first one", async () => {
    const { b, n, m } = ids();
    show([notebook(b)], [page(n, "one", { notebookId: b }), page(m, "two", { notebookId: b })], {
      book: b,
      note: m,
    });
    expect((await text()).state.doc.toString()).toBe("two");
    setSession({ openNoteId: "gone" });
    setSession({ openNotebookId: null });
    setSession({ openNotebookId: b });
    await waitFor(() => expect(session.openNoteId).toBe(n));
  });

  it("keeps the keyboard in the notebook when going back to the library", async () => {
    const { b, n } = ids();
    show([notebook(b)], [page(n, "one", { notebookId: b })], { book: b, note: n });
    await text();
    const back = screen.getByRole("button", { name: "Notebooks" });
    back.focus();
    fireEvent.click(back);
    await screen.findByRole("heading", { name: "Notebooks" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("region", { name: "Notebook" })),
    );
  });

  it("numbers citations by first use, in the text and in the list", async () => {
    const { b, n } = ids();
    const sources = [source("aaaaaa"), source("bbbbbb"), source("cccccc")];
    const body = "First[^bbbbbb] then[^aaaaaa] and[^bbbbbb]. Gone[^zzzzzz]";
    show([notebook(b)], [page(n, body, { notebookId: b, sources })], { book: b, note: n });
    const surface = (await text()).contentDOM;
    const marks = within(surface).getAllByRole("button");
    expect(marks.map((m) => m.textContent)).toEqual(["1", "2", "1"]);
    expect(marks[0]?.getAttribute("aria-label")).toBe("Source 1: Page bbbbbb");
    expect(surface.textContent).toContain("source missing");
    // What is copied and saved stays Markdown.
    expect(liveEditor()?.state.doc.toString()).toBe(body);

    fireEvent.click(screen.getByRole("button", { name: "3 sources" }));
    const rows = within(screen.getByRole("region", { name: "Sources" })).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector(".nb-source-title")?.textContent)).toEqual([
      "Page bbbbbb",
      "Page aaaaaa",
      "Page cccccc",
    ]);
    fireEvent.click(within(rows[2] as HTMLElement).getByRole("button", { name: /^Remove/ }));
    expect(await screen.findByRole("button", { name: "2 sources" })).toBeTruthy();
  });

  it("shows the saved passage when the web page no longer has it", async () => {
    const { b, n } = ids();
    const note = page(n, "Said[^aaaaaa]", { notebookId: b, sources: [source("aaaaaa")] });
    show([notebook(b)], [note], { book: b, note: n });
    fireEvent.click(within((await text()).contentDOM).getByRole("button", { name: /^Source 1/ }));
    expect(
      await screen.findByText(
        "This page has changed since you captured it. This is the saved passage.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Passage aaaaaa")).toBeTruthy();
  });

  it("keeps each page's undo history while other pages are open", async () => {
    const { b, n, m } = ids();
    show([notebook(b)], [page(n, "one", { notebookId: b }), page(m, "two", { notebookId: b })], {
      book: b,
      note: n,
    });
    await type(3, " more");
    setSession({ openNoteId: m });
    await waitFor(() => expect(liveEditor()?.state.doc.toString()).toBe("two"));
    setSession({ openNoteId: n });
    await waitFor(() => expect(liveEditor()?.state.doc.toString()).toBe("one more"));
    fireEvent.keyDown((await text()).contentDOM, { key: "z", ctrlKey: true });
    expect(liveEditor()?.state.doc.toString()).toBe("one");
  });

  it("still saves to the old project when the project changes during a save", async () => {
    const { b, n } = ids();
    const other = `${b}-elsewhere`;
    const { native, setProject } = show(
      [notebook(b), notebook(other, "w2")],
      [page(n, "one", { notebookId: b })],
      { book: b, note: n },
    );
    let release = () => {};
    const waits = new Promise<void>((done) => {
      release = done;
    });
    vi.mocked(call).mockImplementation((async (command: string, args: Record<string, unknown>) => {
      if (command === "note_update") await waits;
      return native.call(command, args);
    }) as unknown as typeof call);

    await type(3, " kept");
    const saving = flushAll();
    setWorkspace(project("w2"));
    setSession({ openNotebookId: null, openNoteId: null });
    setProject("w2");
    expect(await screen.findByText(other)).toBeTruthy();
    release();
    await saving;
    expect(native.note(n).body).toBe("one kept");
    expect(native.called("note_update")[0]).toMatchObject({ workspaceId: "w1" });
  });

  it("says so when saving fails, keeps the text, and saves it on another try", async () => {
    const { b, n } = ids();
    const { native } = show([notebook(b)], [page(n, "one", { notebookId: b })], {
      book: b,
      note: n,
    });
    native.failing.add("note_update");
    await type(3, " kept");
    await flushAll();
    expect(
      await screen.findByText(/Not saved. The disk is full. Your text is still here./),
    ).toBeTruthy();
    native.failing.clear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(native.note(n).body).toBe("one kept"));
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("brings a deleted page back with everything typed in it", async () => {
    const { b, n } = ids();
    const { native } = show([notebook(b)], [page(n, "one", { notebookId: b })], {
      book: b,
      note: n,
    });
    await type(3, " kept");
    fireEvent.click(screen.getByRole("button", { name: "More for this page" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete page" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(liveEditor()?.state.doc.toString()).toBe("one kept"));
    expect(native.note(n).body).toBe("one kept");
  });

  it("moves a page with Alt and an arrow key", async () => {
    const { b, n, m } = ids();
    const { native } = show(
      [notebook(b)],
      [page(n, "one", { notebookId: b }), page(m, "two", { notebookId: b })],
      { book: b, note: n },
    );
    fireEvent.keyDown(await screen.findByRole("button", { name: n }), {
      key: "ArrowDown",
      altKey: true,
    });
    await waitFor(() =>
      expect(native.called("note_move")).toEqual([
        { workspaceId: "w1", id: n, notebookId: b, position: 1 },
      ]),
    );
    const list = within(screen.getByRole("navigation", { name: "Pages" })).getAllByRole("listitem");
    expect(list.map((row) => row.textContent)).toEqual([m, n]);
  });
});
