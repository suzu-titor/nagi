// @vitest-environment jsdom
/** What is written has to arrive, or someone has to say so. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => "C:\\\\Pages") }));

import { session, setSession } from "../../lib/app-state";
import type { Note } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { AppError } from "../../lib/ipc";
import { createPage, editPage, forgetSaved, loadPages, pages, unsavedPages } from "./pages";
import { doc, editor, ids, pageMenu, pause, showPane, type, undoKey } from "./test-pane";

prepareDom();

const start = () => {
  const { b, c, p, q } = ids();
  const pane = showPane(
    [notebook(b), notebook(c)],
    [page(p, "one", { notebookId: b }), page(q, "two", { notebookId: c })],
    { book: b, note: p },
  );
  return { ...pane, b, c, p, q };
};

describe("a page that cannot be saved", () => {
  it("says why, does not try again for nothing, and is saved once it is changed", async () => {
    const { native, p } = start();
    native.refusing.set("note_update", new AppError("invalid", "This note is too long to save."));
    await type(3, " far too long");
    const said = await screen.findByText(/Not saved. This note is too long to save./);
    expect(said.textContent).toContain("only here until you close Nagi");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await pause(1_800);
    await flushAll();
    expect(native.called("note_update")).toHaveLength(1);
    expect(unsavedPages()).toBe(1);
    native.refusing.clear();
    (await editor()).dispatch({ changes: { from: 3, to: 7 }, userEvent: "delete" });
    await waitFor(() => expect(native.note(p).body).toBe("one too long"));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(unsavedPages()).toBe(0);
  });

  it("is not left out of an export without a word", async () => {
    const { native, p } = start();
    native.failing.add("note_update");
    await type(3, " newer");
    await pageMenu("Export this notebook…");
    await screen.findByText(
      `“${p}” has text that is not saved, so nothing was exported. The disk is full.`,
    );
    expect(native.called("note_export")).toEqual([]);
    native.failing.clear();
    await flushAll();
    expect(unsavedPages()).toBe(0);
  });
});

it("exports what was typed a moment ago", async () => {
  const { native, p } = start();
  await type(3, " newer");
  await pageMenu("Export this notebook…");
  await waitFor(() => expect(native.called("note_export")).toHaveLength(1));
  const order = native.calls.map((c) => c.command);
  expect(order.indexOf("note_update")).toBeGreaterThan(0);
  expect(order.indexOf("note_update")).toBeLessThan(order.indexOf("note_export"));
  expect(native.note(p).body).toBe("one newer");
});

it("shows a new source at once, also when an older list of pages arrives after it", async () => {
  const { native, b, p } = start();
  await editor();
  const release = native.hold("note_list", "after");
  const loading = loadPages("w1", b);
  await pause(10);
  editPage(pages[0] as Note, { body: "one[^aaaaaa]" }, [source("aaaaaa")]);
  await flushAll();
  release();
  await loading;
  expect(native.note(p).sources).toHaveLength(1);
  expect(await screen.findByRole("button", { name: "Source 1: Page aaaaaa" })).toBeTruthy();
});

describe("a new page", () => {
  const rows = () =>
    within(screen.getByRole("navigation", { name: "Pages" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent);

  it("is listed once when the list already had it", async () => {
    const { native, b, p } = start();
    await editor();
    const release = native.hold("note_create", "after");
    const making = createPage({ workspaceId: "w1", notebookId: b, title: "New" });
    await pause(10);
    await loadPages("w1", b);
    release();
    await making;
    expect(rows()).toEqual([p, "New"]);
  });

  it("is listed when the list on its way does not have it", async () => {
    const { native, b, p } = start();
    await editor();
    const release = native.hold("note_list", "after");
    const loading = loadPages("w1", b);
    await pause(10);
    const making = createPage({ workspaceId: "w1", notebookId: b, title: "New" });
    await pause(10);
    release();
    await Promise.all([loading, making]);
    expect(rows()).toEqual([p, "New"]);
  });

  it("does not take the place of a page in a notebook opened meanwhile", async () => {
    const { native, b, c, q } = start();
    await editor();
    const release = native.hold("note_create");
    fireEvent.click(screen.getByRole("button", { name: "New page" }));
    setSession({ openNotebookId: c, openNoteId: q });
    await waitFor(() => expect(doc()).toBe("two"));
    release();
    await waitFor(() => expect(native.notes).toHaveLength(3));
    await pause(50);
    expect(session.openNoteId).toBe(q);
    expect(doc()).toBe("two");
    expect(native.notes[2]?.notebookId).toBe(b);
  });
});

it("forgets what could be undone when the project changes", async () => {
  const { b, p, setProject } = start();
  await type(3, " kept");
  setProject("w2");
  await screen.findByText("Make your first notebook");
  setProject("w1", b, p);
  await waitFor(() => expect(doc()).toBe("one kept"));
  await undoKey();
  expect(doc()).toBe("one kept");
});

it("shows what another window has written, and does not save it once more", async () => {
  const { native, b, p } = start();
  await type(3, " here");
  await waitFor(() => expect(native.note(p).body).toBe("one here"));
  await screen.findByText("Saved");
  native.note(p).body = "one there";
  const saved = native.called("note_update").length;
  forgetSaved();
  await loadPages("w1", b);
  await waitFor(() => expect(doc()).toBe("one there"));
  await pause(1_000);
  expect(native.called("note_update")).toHaveLength(saved);
  await type(9, ", and here");
  await waitFor(() => expect(native.note(p).body).toBe("one there, and here"));
});
