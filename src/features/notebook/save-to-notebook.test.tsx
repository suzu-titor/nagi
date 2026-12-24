// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { backend, notebook, page, prepareDom, project, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { setSession, setWorkspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { liveEditor } from "./editor/PageEditor";
import { SaveToNotebook, saveToNotebook } from "./index";
import { Notebook } from "./Notebook";

prepareDom();
const REPLY = { title: "Two tides", body: "Two a day.[^cccccc]", sources: [source("cccccc")] };
let count = 0;

function setup(options: { mounted?: boolean; open?: boolean; body?: string } = {}) {
  count += 1;
  const [b, n, m] = [`b${count}`, `n${count}`, `m${count}`];
  const native = backend(
    [notebook(b, "w1", "Tides")],
    [
      page(n, options.body ?? "First.\n\nLast.", { notebookId: b }),
      page(m, "Elsewhere.", { notebookId: b }),
    ],
  );
  vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
  setWorkspace(project("w1"));
  setSession(
    options.open === false
      ? { openNotebookId: null, openNoteId: null }
      : { openNotebookId: b, openNoteId: n },
  );
  render(() => (
    <>
      {options.mounted !== false && (
        <Notebook
          workspaceId="w1"
          full={true}
          onFull={() => {}}
          onOpenUrl={() => {}}
          onBuild={() => {}}
        />
      )}
      <SaveToNotebook />
    </>
  ));
  return { native, b, n, m };
}
const save = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Save to notebook" }));

describe("saving to a notebook", () => {
  it("offers the cursor of the open page first, and puts text and source there", async () => {
    const { native, n } = setup();
    await screen.findByRole("textbox", { name: "Page text" });
    liveEditor()?.dispatch({ selection: { anchor: 6 } });
    const saved = saveToNotebook(REPLY);
    const first = await screen.findByRole("radio", { name: `At the cursor in “${n}”` });
    expect((first as HTMLInputElement).checked).toBe(true);
    await save();
    expect(await saved).toBe(true);
    expect(native.note(n)).toMatchObject({
      body: "First.\n\nTwo a day.[^cccccc]\n\nLast.",
      sources: [source("cccccc")],
    });
    expect(liveEditor()?.state.doc.toString()).toBe(native.note(n).body);
  });

  it("goes to the end of a page nobody clicked in", async () => {
    const { native, n } = setup();
    await screen.findByRole("textbox", { name: "Page text" });
    const saved = saveToNotebook(REPLY);
    const first = await screen.findByRole("radio", { name: `At the end of “${n}”` });
    expect((first as HTMLInputElement).checked).toBe(true);
    await save();
    await saved;
    expect(native.note(n).body).toBe("First.\n\nLast.\n\nTwo a day.[^cccccc]");
    // Nagi moved the cursor there, and that is not a choice of place either.
    const again = saveToNotebook(REPLY);
    expect(await screen.findByRole("radio", { name: `At the end of “${n}”` })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await again;
  });

  it.each([
    ["a word", "The tide turns twice.\n\nLast.", 6, "The tide turns twice."],
    ["code", "```\none\ntwo\n```\n\nLast.", 7, "```\none\ntwo\n```"],
  ])("goes below the paragraph when the cursor is inside %s", async (_, body, caret, before) => {
    const { native, n } = setup({ body });
    await screen.findByRole("textbox", { name: "Page text" });
    liveEditor()?.dispatch({ selection: { anchor: caret } });
    const saved = saveToNotebook(REPLY);
    await save();
    await saved;
    expect(native.note(n).body).toBe(`${before}\n\nTwo a day.[^cccccc]\n\nLast.`);
    expect(screen.getByRole("button", { name: "Source 1: Page cccccc" })).toBeTruthy();
  });

  it("saves to what a search finds, and to nothing that is not on screen", async () => {
    const { native, n, m } = setup();
    await screen.findByRole("textbox", { name: "Page text" });
    const saved = saveToNotebook(REPLY);
    const find = await screen.findByRole("searchbox", { name: "Find a page or notebook" });
    const chosen = () =>
      screen
        .getAllByRole("radio")
        .filter((r) => (r as HTMLInputElement).checked)
        .map((r) => r.closest("label")?.textContent);
    const button = screen.getByRole("button", { name: "Save to notebook" }) as HTMLButtonElement;
    fireEvent.input(find, { target: { value: "nowhere" } });
    expect(chosen()).toEqual([]);
    expect(button.disabled).toBe(true);
    fireEvent.submit(find.closest("form") as HTMLFormElement);
    fireEvent.input(find, { target: { value: m } });
    expect(chosen()).toEqual([`${m}Tides`]);
    fireEvent.input(find, { target: { value: "" } });
    expect(chosen()).toEqual([`At the end of “${n}”`]);
    fireEvent.input(find, { target: { value: m } });
    // What Enter does in the field.
    fireEvent.submit(find.closest("form") as HTMLFormElement);
    expect(await saved).toBe(true);
    expect(native.note(m).body).toBe("Elsewhere.\n\nTwo a day.[^cccccc]");
    expect(native.note(n).body).toBe("First.\n\nLast.");
  });

  it("adds to the end of another page without opening it", async () => {
    const { native, m } = setup();
    await screen.findByRole("textbox", { name: "Page text" });
    const saved = saveToNotebook(REPLY);
    fireEvent.click(await screen.findByRole("radio", { name: new RegExp(`^${m}`) }));
    await save();
    expect(await saved).toBe(true);
    expect(native.note(m).body).toBe("Elsewhere.\n\nTwo a day.[^cccccc]");
  });

  it("makes a notebook on the way, once, even when the page fails the first time", async () => {
    const { native } = setup({ mounted: false, open: false });
    const saved = saveToNotebook(REPLY);
    fireEvent.click(await screen.findByRole("radio", { name: "New notebook" }));
    fireEvent.input(await screen.findByRole("textbox", { name: "Notebook title" }), {
      target: { value: "Moon" },
    });
    native.failing.add("note_create");
    await save();
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    native.failing.clear();
    await save();
    expect(await saved).toBe(true);
    expect(native.called("notebook_create")).toHaveLength(1);
    expect(native.books.at(-1)?.title).toBe("Moon");
    expect(native.notes.at(-1)).toMatchObject({ title: "Two tides", body: REPLY.body });
  });

  it("saves nothing when cancelled", async () => {
    const { native } = setup({ mounted: false });
    const saved = saveToNotebook(REPLY);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await saved).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(native.called("note_create")).toEqual([]);
    expect(native.called("note_update")).toEqual([]);
  });
});
