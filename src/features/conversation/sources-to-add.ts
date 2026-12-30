/** What Nagi itself holds that can go along with a message: pages, tabs and notebook pages. */
import { tabs, workspace } from "../../lib/app-state";
import type { Note, Notebook } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import type { Command, MenuItem } from "../../ui";
import { notebookToAttachment, noteToAttachment } from "./attachments";
import { inWords } from "./message";
import { readPage } from "./read";
import { addCapture, addContext, setNotice } from "./state";

const others = (pageId: string | null) =>
  tabs.filter((t) => t.url !== "nagi:newtab" && t.id !== pageId);

async function notebookPages(done: () => void): Promise<Command[] | null> {
  const id = workspace()?.id;
  if (!id) return null;
  try {
    const notes = await call("note_list", { workspaceId: id, notebookId: null });
    if (notes.length === 0) {
      setNotice("There are no notebook pages in this project yet.");
      return null;
    }
    return notes.map((n: Note) => ({
      id: n.id,
      group: "Notebook pages",
      label: n.title.trim() || "Untitled",
      icon: "notebook" as const,
      run: () => {
        addContext(noteToAttachment(n));
        done();
      },
    }));
  } catch (e) {
    setNotice(inWords(e));
    return null;
  }
}

async function notebooksToAdd(done: () => void): Promise<Command[] | null> {
  const id = workspace()?.id;
  if (!id) return null;
  try {
    const books = (await call("notebook_list", { workspaceId: id })).filter((b) => !b.archived);
    if (books.length === 0) {
      setNotice("There are no notebooks in this project yet.");
      return null;
    }
    return books.map((book: Notebook) => ({
      id: book.id,
      group: "Notebooks",
      label: book.title.trim() || "Untitled",
      detail: `${book.pages} ${book.pages === 1 ? "page" : "pages"}`,
      icon: "notebook" as const,
      run: () => {
        void call("note_list", { workspaceId: id, notebookId: book.id })
          .then((notes) => {
            const { attachment, omitted } = notebookToAttachment(book, notes);
            addContext(attachment);
            if (omitted > 0) {
              setNotice(
                `${omitted} ${omitted === 1 ? "page was" : "pages were"} left out of “${book.title.trim() || "Untitled"}” to fit.`,
              );
            }
            done();
          })
          .catch((e) => setNotice(inWords(e)));
      },
    }));
  } catch (e) {
    setNotice(inWords(e));
    return null;
  }
}

async function savedSources(done: () => void): Promise<Command[] | null> {
  const id = workspace()?.id;
  if (!id) return null;
  try {
    const list = (await call("research_source_list", { workspaceId: id, researchId: null })).filter(
      (s) => s.characters > 0,
    );
    if (list.length === 0) {
      setNotice("There are no saved sources in this project yet.");
      return null;
    }
    return list.map((s) => ({
      id: s.id,
      group: "Saved sources",
      label: s.title,
      detail: s.url ?? s.path ?? undefined,
      icon: "file" as const,
      run: () => {
        void call("research_source_text", { workspaceId: id, id: s.id, opened: false })
          .then((blocks) => {
            addCapture({
              id: s.id,
              tabId: "",
              scope: s.kind === "selection" ? "selection" : "page",
              source: {
                url: s.url ?? `nagi:source/${s.id}`,
                title: s.title,
                capturedAt: s.capturedAt,
              },
              blocks,
              characters: blocks.reduce((n, b) => n + b.text.length, 0),
              omitted: s.omitted,
            });
            done();
          })
          .catch((e) => setNotice(inWords(e)));
      },
    }));
  } catch (e) {
    setNotice(inWords(e));
    return null;
  }
}

/** `pick` shows a list to choose from, and `done` puts the keyboard back in the box. */
export const sourceItems = (at: {
  pageId: string | null;
  pick: (list: Command[]) => void;
  done: () => void;
}): MenuItem[] => [
  ...(at.pageId
    ? [
        {
          label: "Selected text on the page",
          icon: "research" as const,
          onSelect: () => void readPage(at.pageId as string, "selection"),
        },
        {
          label: "The whole page",
          icon: "browse" as const,
          onSelect: () => void readPage(at.pageId as string, "page"),
        },
      ]
    : []),
  {
    label: "Another open tab…",
    icon: "split",
    disabled: others(at.pageId).length === 0,
    onSelect: () =>
      at.pick(
        others(at.pageId).map((t) => ({
          id: t.id,
          group: "Open tabs",
          label: t.title || t.url,
          detail: t.url,
          icon: "browse" as const,
          run: () => void readPage(t.id, "page"),
        })),
      ),
  },
  {
    label: "A notebook…",
    icon: "notebook",
    onSelect: () => void notebooksToAdd(at.done).then((list) => list && at.pick(list)),
  },
  {
    label: "A notebook page…",
    icon: "notebook",
    onSelect: () => void notebookPages(at.done).then((list) => list && at.pick(list)),
  },
  {
    label: "A saved source…",
    icon: "file",
    onSelect: () => void savedSources(at.done).then((list) => list && at.pick(list)),
  },
];
