/** The notebook as the app shows it, on the stand-in for the native side. For tests only. */
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { vi } from "vitest";
import { setSession, setWorkspace } from "../../lib/app-state";
import type { Notebook as Book, Note } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { MenuHost, ToastHost } from "../../ui";
import { liveEditor } from "./editor/PageEditor";
import { SaveToNotebook } from "./index";
import { Notebook } from "./Notebook";
import { backend, project } from "./test-backend";

let serial = 0;
/** Pages are remembered for the whole session, so every test has its own. */
export function ids() {
  serial += 1;
  const [b, c] = [`book${serial}`, `shelf${serial}`];
  return { b, c, p: `first${serial}`, q: `second${serial}`, r: `third${serial}` };
}

export function showPane(books: Book[], notes: Note[], open: { book?: string; note?: string }) {
  const native = backend(books, notes);
  vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
  setWorkspace(project("w1"));
  setSession({ openNotebookId: open.book ?? null, openNoteId: open.note ?? null });
  const [id, setId] = createSignal("w1");
  const { unmount } = render(() => (
    <>
      <Notebook
        workspaceId={id()}
        full={true}
        onFull={() => {}}
        onOpenUrl={() => {}}
        onBuild={() => {}}
      />
      <SaveToNotebook />
      <MenuHost />
      <ToastHost />
    </>
  ));
  /** Another project, on its library, or on a page of it. */
  const setProject = (to: string, book: string | null = null, note: string | null = null) => {
    setWorkspace(project(to));
    setSession({ openNotebookId: book, openNoteId: note });
    setId(to);
  };
  return { native, setProject, unmount };
}

export async function editor() {
  await screen.findByRole("textbox", { name: "Page text" });
  const view = liveEditor();
  if (!view) throw new Error("The editor did not open.");
  return view;
}
export const doc = () => liveEditor()?.state.doc.toString();
export const type = async (at: number, insert: string) =>
  (await editor()).dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
export const undoKey = async () =>
  fireEvent.keyDown((await editor()).contentDOM, { key: "z", ctrlKey: true });
export const pageMenu = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "More for this page" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
};
export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
