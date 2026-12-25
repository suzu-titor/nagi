/** Highlights into the notebook, each as a quote with its citation. */
import { session, workspace } from "../../lib/app-state";
import type { Highlight } from "../../lib/commands/research";
import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { addToPage, editorLink } from "../notebook/editor-link";
import { createPage, loadedNotebook, loadPages, nameOf, openPage, pages } from "../notebook/pages";
import { showPanel } from "../shell/view";
import { quotes } from "./ask";
import { attempt, current, setAll } from "./state";

/** Where they go when no page of the research is open. */
const PAGE = "Highlights";

/** The research's notebook, made again when it was deleted. */
export async function notebookOf(): Promise<string | null> {
  const research = current();
  if (!research) return null;
  if (research.notebookId) return research.notebookId;
  const { id, workspaceId } = research;
  const book = await call("research_notebook", { workspaceId, id });
  setAll((r) => r.id === id, { notebookId: book.id });
  return book.id;
}

export async function toNotebook(list: Highlight[]): Promise<void> {
  await attempt("The highlight could not be added to the notebook.", async () => {
    const workspaceId = workspace()?.id;
    const notebookId = await notebookOf();
    const { body, sources } = quotes(list);
    if (!workspaceId || !notebookId || !body) return;
    if (loadedNotebook() !== notebookId) await loadPages(workspaceId, notebookId);
    // The page being written, or else the one that collects them.
    const open = pages.find((p) => p.id === session.openNoteId);
    let page = open ?? pages.find((p) => p.title === PAGE);
    if (page) {
      addToPage(page, body, sources, editorLink()?.hasCaret(page.id) ? "cursor" : "end");
    } else page = await createPage({ workspaceId, notebookId, title: PAGE, body, sources });
    const { id } = page;
    showToast(`Added to “${nameOf(page)}” in the notebook`, {
      action: {
        label: "Show",
        run: () => {
          openPage(notebookId, id);
          showPanel("notebook");
        },
      },
    });
  });
}
