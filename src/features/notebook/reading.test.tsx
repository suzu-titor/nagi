// @vitest-environment jsdom
/** A page that is only being read: what can be done in it, and what the editor makes of that. */
import { fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { notebook, page, prepareDom } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { session } from "../../lib/app-state";
import { shownTag } from "./cards";
import { doc, editor, ids, pageMenu, showPane, type, undoKey } from "./test-pane";

prepareDom();

const read = async (body: string) => {
  const { b, p, q } = ids();
  const { native } = showPane(
    [notebook(b)],
    [page(p, body.replaceAll("OTHER", q), { notebookId: b }), page(q, "two", { notebookId: b })],
    { book: b, note: p },
  );
  await editor();
  return { native, p, q };
};

it("ticks a task, saves it, and lets the editor take it back", async () => {
  const { native, p } = await read("- [ ] Boots\n- [ ] Lamp");
  await type(11, "!");
  await pageMenu("Reading view");
  const box = (at: number) => screen.getAllByRole("checkbox")[at] as HTMLElement;
  await screen.findAllByRole("checkbox");
  fireEvent.click(box(1));
  await waitFor(() => expect(box(1).getAttribute("aria-checked")).toBe("true"));
  expect(box(0).getAttribute("aria-checked")).toBe("false");
  await waitFor(() => expect(native.note(p).body).toBe("- [ ] Boots!\n- [x] Lamp"));
  await pageMenu("Edit");
  await editor();
  expect(doc()).toBe("- [ ] Boots!\n- [x] Lamp");
  await undoKey();
  expect(doc()).toBe("- [ ] Boots!\n- [ ] Lamp");
  await undoKey();
  expect(doc()).toBe("- [ ] Boots\n- [ ] Lamp");
});

it("leads to other pages, by the name they have or the words that were chosen", async () => {
  const { q } = await read('[Old name](nagi:note/OTHER) and [there](nagi:note/OTHER "own")');
  await pageMenu("Reading view");
  expect((await screen.findByRole("link", { name: "there" })).title).toBe("");
  fireEvent.click(screen.getByRole("link", { name: q }));
  await waitFor(() => expect(session.openNoteId).toBe(q));
});

it("leads to everything with a tag", async () => {
  await read("Gulls #sea");
  await pageMenu("Reading view");
  fireEvent.click(await screen.findByText("#sea"));
  expect([shownTag(), session.openNotebookId, session.openNoteId]).toEqual(["sea", null, null]);
});
