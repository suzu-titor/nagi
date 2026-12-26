/** Gives a research and its notebook the name and the cover an assistant found for them. */
import { workspace } from "../../lib/app-state";
import type { Research } from "../../lib/commands/research";
import type { Notebook } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import type { Look } from "../notebook/library/naming";
import { loadNotebooks } from "../notebook/pages";
import { aimOf } from "./aim";
import { loadAll } from "./state";
import { titleFrom, UNTITLED } from "./title";

/** Nagi made this title from the words of the question. One the person wrote is never changed. */
export const isMadeUp = (title: string, ...from: string[]) =>
  title === UNTITLED || from.some((t) => title === titleFrom(t) || title === titleFrom(aimOf(t)));

export const bookOf = async (r: Pick<Research, "workspaceId" | "notebookId">) =>
  (await call("notebook_list", { workspaceId: r.workspaceId })).find((b) => b.id === r.notebookId);

export async function nameResearch(
  at: { workspaceId: string; researchId: string; threadId: string | null },
  named: { title: string | null; question?: string } & Look,
  /** The words it began with, and the title they gave when that is not simply made from them. */
  from: { text: string; title?: string },
  /** Its cover before the assistant was asked. One that was changed since then stays. */
  before: Notebook | undefined,
): Promise<string | null> {
  const { workspaceId, researchId } = at;
  const research = (await call("research_list", { workspaceId })).find((r) => r.id === researchId);
  if (!research) return null;
  const old = research.title;
  const free = old === from.title || isMadeUp(old, from.text, research.question);
  const title = (free && named.title) || old;
  const question = research.question || named.question || "";
  if (title !== old || question !== research.question) {
    const { status, archived } = research;
    await call("research_update", {
      ...{ workspaceId, id: researchId, title, question, status, archived },
    }).catch(() => {});
  }
  const book = free && before ? await bookOf(research).catch(() => undefined) : undefined;
  if (book && before) {
    const same = book.color === before.color && book.symbol === before.symbol && !book.picture;
    const { id, texture } = book;
    await call("notebook_update", {
      ...{ workspaceId, id, texture, title: book.title === old ? title : book.title },
      color: (same && named.color) || book.color,
      symbol: (same && named.symbol) || book.symbol,
    }).catch(() => {});
  }
  if (free && named.title && at.threadId) {
    await call("thread_rename", { threadId: at.threadId, title }).catch(() => {});
  }
  if (workspace()?.id === workspaceId) {
    void loadAll().catch(() => {});
    void loadNotebooks(workspaceId).catch(() => {});
  }
  return title;
}
