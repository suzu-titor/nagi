/** What Nagi itself holds that can go along with a message: pages, tabs and notebook pages. */
import { tabs, workspace } from "../../lib/app-state";
import type { Note } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import type { Command, MenuItem } from "../../ui";
import { noteToAttachment } from "./attachments";
import { inWords } from "./message";
import { readPage } from "./read";
import { addContext, setNotice } from "./state";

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
    label: "A notebook page…",
    icon: "notebook",
    onSelect: () => void notebookPages(at.done).then((list) => list && at.pick(list)),
  },
];
