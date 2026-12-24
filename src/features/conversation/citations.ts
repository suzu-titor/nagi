import type { AgentRun, ContextAttachment, PageBlock, PageSource } from "../../lib/contracts";
import { isSource } from "./turn";

type Source = Extract<ContextAttachment, { kind: "page" | "selection" }>;

export interface Citation {
  /** As written in the reply, for example "S1.p4". */
  id: string;
  /** Counts from 1 in the order the reply cites them. */
  number: number;
  source: Source;
  block: PageBlock;
}

const GROUP = /\[(S\d+\.p\d+(?:\s*[,;]\s*S\d+\.p\d+)*)\]/g;
const MAX_EXCERPT = 2_000;

/** Every id the text cites, in order, once each. */
export function citedIds(text: string): string[] {
  const ids = [...text.matchAll(GROUP)].flatMap((m) => (m[1] as string).split(/\s*[,;]\s*/));
  return [...new Set(ids)];
}

/** Looks an id up in what was actually sent. Null when it was never sent. */
export function findPassage(
  context: ContextAttachment[],
  id: string,
): { source: Source; block: PageBlock } | null {
  const [label, blockId] = id.split(".");
  for (const item of context) {
    if (!isSource(item) || item.label !== label) continue;
    const block = item.blocks.find((b) => b.id === blockId);
    if (block) return { source: item, block };
  }
  return null;
}

/** Citations that exist, numbered. Ids that were never sent are listed apart. */
export function citations(
  text: string,
  context: ContextAttachment[],
): { found: Citation[]; missing: string[] } {
  const found: Citation[] = [];
  const missing: string[] = [];
  for (const id of citedIds(text)) {
    const passage = findPassage(context, id);
    if (passage) found.push({ id, number: found.length + 1, ...passage });
    else missing.push(id);
  }
  return { found, missing };
}

/** A short id for a source inside one note. */
export function sourceId(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...crypto.getRandomValues(new Uint8Array(8))].map((n) => letters[n % 36]).join("");
}

/**
 * Turns a reply into note text. Each cited passage becomes a source of the
 * note. Ids that were never sent are dropped, so a note never cites nothing.
 */
export function toNote(
  text: string,
  context: ContextAttachment[],
): { body: string; sources: PageSource[] } {
  const sources = new Map<string, PageSource>();
  for (const { id, source, block } of citations(text, context).found) {
    sources.set(id, {
      id: sourceId(),
      ...source.source,
      excerpt: [...block.text].slice(0, MAX_EXCERPT).join(""),
    });
  }
  // The space before a marker goes too, so nothing is left hanging before a full stop.
  const body = text.replace(new RegExp(` *${GROUP.source}`, "g"), (_, ids: string) =>
    ids
      .split(/\s*[,;]\s*/)
      .flatMap((id) => (sources.has(id) ? [`[^${sources.get(id)?.id}]`] : []))
      .join(""),
  );
  return { body: body.trim(), sources: [...sources.values()] };
}

export const runCitations = (run: AgentRun, text: string) => citations(text, run.context);
