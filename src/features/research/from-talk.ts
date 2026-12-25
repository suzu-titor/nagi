/** Makes a research of a conversation, from what Nagi has read for it already. */
import { unwrap } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { NewSource } from "../../lib/commands/research";
import type { AgentRun, ContextAttachment, PageBlock, Thread } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { changedCover, freshCover } from "../notebook/library";
import { loadNotebooks, notebooks } from "../notebook/pages";
import { siteName } from "../shell/sites";
import { showPanel } from "../shell/view";
import { openResearch } from "./place";
import { loadAll } from "./state";

type Read = Extract<ContextAttachment, { kind: "page" | "selection" }>;

/**
 * The pages of a conversation, once each, as they were read. Where only passages were read,
 * the passages are the source. What is kept in another research has no page of its own.
 */
export function pagesIn(runs: Pick<AgentRun, "context">[]): NewSource[] {
  const read = runs
    .flatMap((r) => r.context)
    .filter((c): c is Read => c.kind === "page" || c.kind === "selection")
    .filter((c) => /^https?:/.test(c.source.url));
  const pages = new Map<string, Read[]>();
  for (const item of read)
    pages.set(item.source.url, [...(pages.get(item.source.url) ?? []), item]);
  return [...pages.values()].map((all) => {
    const whole = all.findLast((c) => c.kind === "page");
    const last = whole ?? (all.at(-1) as Read);
    const seen = new Set<string>();
    const passages = all
      .flatMap((c) => c.blocks)
      .filter((b) => !seen.has(b.text) && seen.add(b.text))
      .map((b, i): PageBlock => ({ ...b, id: `p${i + 1}` }));
    return {
      ...{ kind: last.kind, url: last.source.url, path: null, noteId: null },
      title: last.source.title.trim() || siteName(last.source.url),
      text: {
        capturedAt: last.source.capturedAt,
        blocks: whole ? whole.blocks : passages,
        omitted: last.omitted,
      },
    };
  });
}

/** Makes it, links the conversation and opens both. The conversation stays filed where it is. */
export async function startResearch(
  talk: Pick<Thread, "id" | "workspaceId">,
  about: { title: string; question: string },
  pages: NewSource[],
): Promise<void> {
  const { workspaceId } = talk;
  if (!notebooks.length) await loadNotebooks(workspaceId);
  const { color, symbol, texture } = changedCover(about.title, freshCover(notebooks));
  const made = await call("research_create", { workspaceId, ...about, color, symbol, texture });
  const { id } = made;
  // One after another, so the list has the order they were read in.
  let missed = 0;
  for (const source of pages) {
    const kept = structuredClone(unwrap(source));
    await call("research_source_add", { workspaceId, researchId: id, source: kept }).catch(() => {
      missed += 1;
    });
  }
  await call("research_set_thread", { workspaceId, id, threadId: talk.id });
  if (workspace()?.id !== workspaceId) return;
  await Promise.all([loadAll(), loadNotebooks(workspaceId)]);
  await openResearch(id);
  showPanel("agent");
  if (missed) {
    throw new AppError(
      "partial",
      `The research is there, but ${missed} of its pages could not be kept.`,
    );
  }
}
