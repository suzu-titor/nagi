/**
 * What an assistant is not to see, because its notebook is hidden from AI. The core refuses it
 * wherever it is sent. This only keeps the interface from sending along again, by itself, what
 * a conversation was given before the notebook was hidden.
 */
import { createSignal } from "solid-js";
import type { ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";

const [unseen, setUnseen] = createSignal<ReadonlySet<string>>(new Set());

export async function loadUnseen(): Promise<void> {
  const ids = await call("ai_unseen").catch(() => null);
  if (ids) setUnseen(new Set(ids));
}

/** As the core reads it: the id inside `notebook:ID`, `highlight:ID`, `PAGE:part` and the like. */
const bare = (id: string) => id.replace(/^(notebook|highlight|research):/, "").split(":")[0] ?? id;

export function isUnseen(item: ContextAttachment): boolean {
  if (item.kind !== "note" && item.kind !== "page" && item.kind !== "selection") return false;
  if (item.id.startsWith("thread:") || item.id.startsWith("talk:")) return false;
  const source = item.kind === "note" ? null : /^nagi:source\/(.+)$/.exec(item.source.url)?.[1];
  return unseen().has(bare(item.id)) || (!!source && unseen().has(source));
}

export const isUnseenId = (id: string): boolean => unseen().has(bare(id));
