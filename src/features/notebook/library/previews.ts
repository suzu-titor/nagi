/** What is written on the page of each notebook that changed last, for a small picture of it. */
import { createStore, reconcile } from "solid-js/store";
import { workspace } from "../../../lib/app-state";
import type { NotebookPreview, PageBlock } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { keptText } from "../../research/blocks";

const [previews, setPreviews] = createStore<Record<string, NotebookPreview>>({});
export const previewOf = (notebookId: string): NotebookPreview | undefined => previews[notebookId];

let loads = 0;
export async function loadPreviews(workspaceId: string): Promise<void> {
  loads += 1;
  const mine = loads;
  const found = await call("notebook_previews", { workspaceId });
  if (mine !== loads || workspace()?.id !== workspaceId) return;
  setPreviews(reconcile(Object.fromEntries(found.map((p) => [p.notebookId, p]))));
}

const MARK = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
export type Line = Pick<PageBlock, "kind"> & { text: string };

/** The lines of a page as they are drawn. The last one may stop in the middle, as it was cut. */
export const linesOf = (text: string): Line[] =>
  keptText(text, "markdown").blocks.flatMap(({ kind, text }): Line[] => {
    if (kind !== "list" && kind !== "table") return [{ kind, text }];
    const lines = text.split("\n").filter((line) => line.trim());
    return lines.map((line) => ({ kind, text: line.replace(MARK, "") }));
  });
