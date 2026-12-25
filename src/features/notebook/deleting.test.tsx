// @vitest-environment jsdom
/** Deleting pages and notebooks, and the way back. */
import { fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => "C:\\\\Pages") }));

import { session } from "../../lib/app-state";
import { showToast } from "../../ui";
import { deleteNotebook, deletePage, pages, unsavedPages } from "./pages";
import { doc, editor, ids, pageMenu, pause, showPane, type } from "./test-pane";

prepareDom();
const button = (name: string | RegExp) => screen.findByRole("button", { name });

describe("deleting", () => {
  it("brings back every page that was deleted in a row, with one Undo", async () => {
    const { b, p, q, r } = ids();
    const all = [p, q, r].map((id) => page(id, `Text of ${id}`, { notebookId: b }));
    const { native } = showPane([notebook(b)], all, { book: b, note: p });
    await editor();
    await pageMenu("Delete page");
    await screen.findByText(`Deleted “${p}”`);
    await pageMenu("Delete page");
    await screen.findByText("Deleted 2 pages");
    expect(pages.map((x) => x.id)).toEqual([r]);
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(pages.map((x) => x.id)).toEqual([p, q, r]));
    // Back where the deleting began.
    await waitFor(() => expect(session.openNoteId).toBe(p));
    expect(native.called("note_restore").map((a) => a.id)).toEqual([q, p]);
  });

  it("keeps the way back when another message comes in between", async () => {
    const { b, p, q } = ids();
    showPane(
      [notebook(b)],
      [page(p, "one", { notebookId: b }), page(q, "two", { notebookId: b })],
      {
        book: b,
        note: p,
      },
    );
    await editor();
    await pageMenu("Delete page");
    await button("Undo");
    showToast("Exported 1 page");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    fireEvent.click(await button("Dismiss"));
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(session.openNoteId).toBe(p));
  });

  it("leaves the keyboard on the page that opens after one is deleted from the list", async () => {
    // jsdom has no layout, so it says that nothing is on screen.
    const seen = vi
      .spyOn(HTMLElement.prototype, "offsetParent", "get")
      .mockImplementation(() => document.body);
    try {
      const { b, p, q } = ids();
      const all = [p, q].map((id) => page(id, id, { notebookId: b }));
      showPane([notebook(b)], all, { book: b, note: p });
      await editor();
      const row = (id: string) => document.querySelector<HTMLElement>(`.nb-row[title="${id}"]`);
      row(p)?.focus();
      fireEvent.contextMenu(row(p) as HTMLElement);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete page" }));
      await waitFor(() => expect(row(p)).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(row(q)));
      // What can still be undone would count for the next test.
      fireEvent.click(await button("Dismiss"));
    } finally {
      seen.mockRestore();
    }
  });

  it("does not save what was typed while a notebook was being deleted, and has it after Undo", async () => {
    const { b, p } = ids();
    const { native } = showPane([notebook(b)], [page(p, "one", { notebookId: b })], {
      book: b,
      note: p,
    });
    await editor();
    const release = native.hold("notebook_delete");
    void deleteNotebook(notebook(b));
    await waitFor(() => expect(native.called("notebook_delete")).toHaveLength(1));
    await type(3, " more");
    release();
    await button("Undo");
    await pause(700);
    expect(native.called("note_update")).toEqual([]);
    expect(unsavedPages()).toBe(0);
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(native.note(p).body).toBe("one more"));
  });

  it("offers another try for what could not be brought back", async () => {
    const { b, p } = ids();
    const { native } = showPane([notebook(b)], [page(p, "one", { notebookId: b })], {
      book: b,
      note: p,
    });
    await editor();
    await pageMenu("Delete page");
    native.failing.add("note_restore");
    fireEvent.click(await button("Undo"));
    await screen.findByText(`Could not bring back “${p}”. The disk is full.`);
    native.failing.clear();
    fireEvent.click(await button("Try again"));
    await waitFor(() => expect(session.openNoteId).toBe(p));
  });

  it("does not save a deleted page, and has what was typed meanwhile after Undo", async () => {
    const { b, p } = ids();
    const { native } = showPane([notebook(b)], [page(p, "one", { notebookId: b })], {
      book: b,
      note: p,
    });
    await editor();
    const release = native.hold("note_delete");
    await pageMenu("Delete page");
    await waitFor(() => expect(native.called("note_delete")).toHaveLength(1));
    await type(3, " more");
    release();
    await button("Undo");
    await pause(700);
    expect(native.called("note_update")).toEqual([]);
    expect(unsavedPages()).toBe(0);
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(doc()).toBe("one more"));
    await waitFor(() => expect(native.note(p).body).toBe("one more"));
  });
});

describe("another project", () => {
  const open = async () => {
    const { b, c, p } = ids();
    const pane = showPane([notebook(b), notebook(c, "w2")], [page(p, "one", { notebookId: b })], {
      book: b,
      note: p,
    });
    await editor();
    /** The other project's library, on screen. */
    const there = async () => {
      expect(await screen.findByRole("button", { name: `${c}, No pages` })).toBeTruthy();
      expect(screen.queryByRole("button", { name: `${b}, No pages` })).toBeNull();
    };
    return { ...pane, b, p, there };
  };

  it("keeps its notebooks on screen when a page of the last one is brought back", async () => {
    const { native, p, setProject, there } = await open();
    await pageMenu("Delete page");
    await button("Undo");
    setProject("w2");
    await there();
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(native.called("note_restore")).toHaveLength(1));
    await pause(50);
    await there();
    expect(native.called("note_restore")).toEqual([{ workspaceId: "w1", id: p }]);
  });

  it("keeps them when a delete of the last one is only done now", async () => {
    const { native, setProject, there } = await open();
    const release = native.hold("note_delete");
    const deleting = deletePage(pages[0] as (typeof pages)[number]);
    setProject("w2");
    await there();
    release();
    await deleting;
    await pause(50);
    await there();
  });

  it("keeps them when a notebook of the last one is brought back", async () => {
    const { native, b, setProject, there } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Notebooks" }));
    fireEvent.keyDown(await button(`${b}, No pages`), { key: "Delete" });
    await button("Undo");
    setProject("w2");
    await there();
    fireEvent.click(await button("Undo"));
    await waitFor(() => expect(native.called("notebook_restore")).toHaveLength(1));
    await pause(50);
    await there();
  });
});
