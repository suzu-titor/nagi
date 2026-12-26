// @vitest-environment jsdom
/** Finding the way between pages, with the mouse and the keyboard. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { session, setSession } from "../../lib/app-state";
import { noteToAttachment } from "../conversation";
import { ATTACHMENT_MIME } from "../conversation/attachments";
import { doc, editor, ids, pause, showPane } from "./test-pane";

prepareDom();

const start = async (body = "one") => {
  const { b, c, p, q, r } = ids();
  const pane = showPane(
    [notebook(b), notebook(c)],
    [
      page(p, body, { notebookId: b, sources: [source("aaaaaa")] }),
      page(q, "two", { notebookId: b }),
      page(r, "three", { notebookId: c }),
    ],
    { book: b, note: p },
  );
  await editor();
  const row = (name: string) =>
    within(screen.getByRole("navigation", { name: "Pages" })).getByRole("button", { name });
  return { ...pane, b, c, p, q, r, row };
};

describe("the list of pages", () => {
  it("is one stop for Tab, at the open page, and arrow keys reach the others", async () => {
    const { p, q, row } = await start();
    setSession({ openNoteId: q });
    await waitFor(() => expect(row(q).tabIndex).toBe(0));
    expect(row(p).tabIndex).toBe(-1);
    row(q).focus();
    fireEvent.keyDown(row(q), { key: "ArrowUp" });
    expect(document.activeElement).toBe(row(p));
    // Tab goes on from here, not back to the open page.
    expect([row(p).tabIndex, row(q).tabIndex]).toEqual([0, -1]);
    fireEvent.keyDown(row(p), { key: "End" });
    expect(document.activeElement).toBe(row(q));
    fireEvent.keyDown(row(q), { key: "Home" });
    expect(document.activeElement).toBe(row(p));
    fireEvent.keyDown(row(p), { key: "ArrowUp" });
    expect(document.activeElement).toBe(row(p));
    row(p).blur();
    expect([row(p).tabIndex, row(q).tabIndex]).toEqual([-1, 0]);
  });

  it("does not type a page's title into the text or the title when its row is dropped there", async () => {
    const { native, p } = await start();
    const note = noteToAttachment(native.note(p));
    const dataTransfer = {
      types: [ATTACHMENT_MIME, "text/plain"],
      getData: (type: string) => (type === "text/plain" ? note.title : JSON.stringify(note)),
      dropEffect: "move",
    };
    const text = (await editor()).contentDOM;
    for (const at of [text, screen.getByRole("textbox", { name: "Page title" })]) {
      // Both are cancelled: the first shows that it cannot go here, the second stops the browser.
      expect(fireEvent.dragOver(at, { dataTransfer })).toBe(false);
      expect(dataTransfer.dropEffect).toBe("none");
      expect(fireEvent.drop(at, { dataTransfer })).toBe(false);
    }
    expect(doc()).toBe("one");
    // Text from anywhere else can still be dropped.
    const plain = { types: ["text/plain"], getData: () => "words", dropEffect: "copy" };
    expect(fireEvent.dragOver(text, { dataTransfer: plain })).toBe(true);
  });
});

describe("a link to a page", () => {
  it("leads into another notebook too, and says when the page is gone", async () => {
    const { native, c, r } = await start(`See [Three](nagi:note/PAGE) or [Gone](nagi:note/gone).`);
    const link = (name: string) =>
      screen.findByRole("button", { name }).then((el) => fireEvent.click(el));
    // The name of the page is only known now.
    const view = await editor();
    const at = view.state.doc.toString().indexOf("PAGE");
    view.dispatch({ changes: { from: at, to: at + 4, insert: r } });
    await link("Gone");
    expect(await screen.findByText("That page is not in this project any more.")).toBeTruthy();
    // It has the name the page has now, not the one it was written with.
    await link(r);
    await waitFor(() => expect(session.openNotebookId).toBe(c));
    await waitFor(() => expect(doc()).toBe("three"));
    expect(native.notes).toHaveLength(3);
  });
});

it("scrolls to the saved passage of a changed web page, also when the list was closed", async () => {
  const seen: unknown[] = [];
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    seen.push((this as HTMLElement).dataset.source);
  });
  await start("Claim.[^aaaaaa]");
  fireEvent.click(await screen.findByRole("button", { name: "Source 1: Page aaaaaa" }));
  await screen.findByText(/This page has changed since you captured it/);
  await waitFor(() => expect(seen).toContain("aaaaaa"));
  scroll.mockRestore();
});

it("comes back to the same place in a page after a visit to a shorter one", async () => {
  const { p, q } = await start();
  const pane = document.querySelector(".nb-scroll") as HTMLElement;
  // As a browser does it: a page that is too short scrolls up by itself.
  let top = 0;
  let room = 5_000;
  const move = (to: number) => {
    const next = Math.min(to, room);
    if (next === top) return;
    top = next;
    fireEvent.scroll(pane);
  };
  Object.defineProperty(pane, "scrollTop", { get: () => Math.min(top, room), set: move });
  pane.scrollTop = 3_000;
  room = 200;
  setSession({ openNoteId: q });
  move(200);
  await pause(50);
  expect(pane.scrollTop).toBe(0);
  room = 5_000;
  setSession({ openNoteId: p });
  await waitFor(() => expect(pane.scrollTop).toBe(3_000));
});
