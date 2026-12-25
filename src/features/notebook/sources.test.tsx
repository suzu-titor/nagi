// @vitest-environment jsdom
/** Sources stay with the words that cite them, wherever those go. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { setSession } from "../../lib/app-state";
import { flushAll } from "../../lib/flush";
import { saveToNotebook } from "./index";
import { doc, editor, ids, showPane, undoKey } from "./test-pane";

prepareDom();
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const marks = async () =>
  within((await editor()).contentDOM)
    .queryAllByRole("button")
    .map((m) => m.getAttribute("aria-label"));

describe("sources", () => {
  it("come along when text is cut from one page and pasted into another", async () => {
    const { b, p, q } = ids();
    const { native } = showPane(
      [notebook(b)],
      [
        page(p, "Claim.[^aaaaaa]", { notebookId: b, sources: [source("aaaaaa")] }),
        page(q, "", { notebookId: b }),
      ],
      { book: b, note: p },
    );
    const cut = (await editor()).state.doc.toString();
    (await editor()).dispatch({ changes: { from: 0, to: cut.length }, userEvent: "delete.cut" });
    setSession({ openNoteId: q });
    await waitFor(() => expect(doc()).toBe(""));
    (await editor()).dispatch({ changes: { from: 0, insert: cut }, userEvent: "input.paste" });
    await waitFor(async () => expect(await marks()).toEqual(["Source 1: Page aaaaaa"]));
    await flushAll();
    expect(native.note(q)).toMatchObject({ body: cut, sources: [source("aaaaaa")] });
  });

  it("come back with a sentence, also when they were removed after it", async () => {
    const { b, p } = ids();
    const { native } = showPane(
      [notebook(b)],
      [page(p, "Keep. Claim.[^aaaaaa]", { notebookId: b, sources: [source("aaaaaa")] })],
      { book: b, note: p },
    );
    (await editor()).dispatch({ changes: { from: 5, to: 21 }, userEvent: "delete" });
    fireEvent.click(await button("1 source"));
    fireEvent.click(await button(/^Remove/));
    await waitFor(() => expect(native.note(p).sources).toHaveLength(0));
    await undoKey();
    await waitFor(async () => expect(await marks()).toEqual(["Source 1: Page aaaaaa"]));
    // The message about the source still offers what has happened already.
    fireEvent.click(await button("Undo"));
    await flushAll();
    expect(native.note(p)).toMatchObject({
      body: "Keep. Claim.[^aaaaaa]",
      sources: [source("aaaaaa")],
    });
  });

  it("are listed once when two saved replies cite the same passage", async () => {
    const { b, p, q } = ids();
    const { native } = showPane(
      [notebook(b)],
      [page(p, "First.", { notebookId: b }), page(q, "Other.", { notebookId: b })],
      { book: b, note: p },
    );
    await editor();
    const save = async (id: string, to: string) => {
      const sources = [{ ...source("cccccc"), id }];
      const saved = saveToNotebook({ title: "x", body: `Claim.[^${id}]`, sources });
      fireEvent.click(await screen.findByRole("radio", { name: new RegExp(to) }));
      fireEvent.click(await button("Save to notebook"));
      await saved;
    };
    // In the open page, and in one that is only read from the database.
    for (const to of [p, q]) {
      await save("cccccc", to);
      await save("dddddd", to);
      expect(native.note(to).sources).toEqual([source("cccccc")]);
      expect(native.note(to).body).toMatch(/\n\nClaim.\[\^cccccc\]\n\nClaim.\[\^cccccc\]$/);
    }
    expect(await marks()).toEqual(["Source 1: Page cccccc", "Source 1: Page cccccc"]);
  });
});
