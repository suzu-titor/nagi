/**
 * The pages that assistants use, by conversation. They live in the core. This only knows how
 * they stand, and which of them the Browser tool shows in place of the person's own tabs.
 */
import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import type { AgentPage, AgentPageAction } from "../../lib/commands/agentpage";
import { AppError, call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import type { Surface } from "../browser/BrowserPane";
import { activeRun, providers, runs, threadId } from "../conversation/state";

const [pages, setPages] = createStore<Record<string, AgentPage>>({});
const [watched, setWatched] = createStore<Record<string, boolean>>({});
/** Whether one of them is on screen, where its bar already says everything. */
export const [onScreen, setOnScreen] = createSignal(false);

/** The page of the conversation that is open. */
export const agentPage = (): AgentPage | undefined => pages[threadId() ?? ""];
export const watching = (): boolean => !!agentPage() && !!watched[threadId() ?? ""];
export function watch(yes: boolean): void {
  const id = threadId();
  if (id) setWatched(id, yes);
}

/** The assistant is at work, so it may use the page at any moment. */
export const working = (): boolean => activeRun() !== undefined;

/** The one who used it last, by name. */
export function whose(): string {
  const run = activeRun() ?? runs().at(-1);
  return providers()?.find((p) => p.id === run?.provider)?.name ?? "The assistant";
}

export const shortAddress = (url: string): string => url.replace(/^https?:\/\/(www\.)?|\/$/g, "");

const nameOf = (id: string) => `agent-${id}`;
const threadOf = (name: string) => name.slice("agent-".length);
export const pageName = (page: AgentPage): string => nameOf(page.threadId);

function keep(page: AgentPage): void {
  setPages(page.threadId, page);
}
function forget(id: string): void {
  setPages(produce((all) => void delete all[id]));
  setWatched(produce((all) => void delete all[id]));
}

let heard = false;
/** Hears about the pages from now on. */
export function listen(): void {
  if (heard) return;
  heard = true;
  void on("agentpage:changed", keep);
  void on("agentpage:closed", ({ threadId }) => forget(threadId));
}

/** Another window may have been there before this one. */
export async function lookUp(id: string): Promise<void> {
  const known = !!pages[id];
  const found = await call("agent_page_state", { threadId: id }).catch(() => null);
  if (found) keep(found);
  else if (known) forget(id);
}

/** One after the other, as the core answers from several threads. */
let last: Promise<unknown> = Promise.resolve();
function ask(id: string, action: AgentPageAction): Promise<string | null> {
  const next = last.then(() => call("agent_page", { threadId: id, action }));
  last = next.catch(() => {});
  return next;
}

export async function act(kind: "back" | "reload" | "take" | "giveBack" | "close"): Promise<void> {
  const id = threadId();
  if (!id) return;
  try {
    await ask(id, { kind });
    if (kind === "close") forget(id);
  } catch (e) {
    showToast(e instanceof AppError ? e.message : "That didn't work. Try once more.");
  }
}

export const surface: Surface = {
  show: (name, bounds) => ask(threadOf(name), { kind: "show", bounds }),
  move: (name, bounds) => ask(threadOf(name), { kind: "show", bounds }),
  hide: (name) => ask(threadOf(name), { kind: "hide" }),
  snapshot: (name) => ask(threadOf(name), { kind: "snapshot" }),
  reload: (name) => ask(threadOf(name), { kind: "reload" }),
  page: (name) => pages[threadOf(name)],
};
