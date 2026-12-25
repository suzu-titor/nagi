import type { AgentRun, ContextAttachment, PageSource } from "../../lib/contracts";
import { isSource, replyText } from "./turn";
import { firstLine } from "./words";

/** One passage a reply points to. */
export interface Citation {
  /** As written in the reply: "S1.p4", or a note's own source id. */
  id: string;
  /** Counts from 1 in the order the reply cites them. */
  number: number;
  /** Passages with the same key come from the same page. */
  page: string;
  title: string;
  url: string;
  capturedAt: number;
  /** The passage as it was read. Empty when a note kept only the address. */
  text: string;
  /** The tab it was read in. */
  tabId: string | null;
}

const READ = /\[(S\d+\.p\d+(?:\s*[,;]\s*S\d+\.p\d+)*)\]/;
const KEPT = /\[\^([a-z0-9]{6,12})\]/;
const ANY = new RegExp(`${READ.source}|${KEPT.source}`, "g");
const CODE =
  /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[`~]*[ \t]*$|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm;
const MAX_EXCERPT = 2_000;

/** Blanks out fenced and inline code, where brackets mean literal text. */
const withoutCode = (text: string) => text.replace(CODE, (code) => code.replace(/[^\n]/g, " "));

const idsIn = (read: string | undefined, kept: string | undefined) =>
  read ? read.split(/\s*[,;]\s*/) : [kept as string];

/** Every id the text cites, in order, once each. */
export const citedIds = (text: string): string[] => [
  ...new Set([...withoutCode(text).matchAll(ANY)].flatMap((m) => idsIn(m[1], m[2]))),
];

/** Looks an id up in what was actually sent. Null when it was never sent. */
export function findPassage(
  context: ContextAttachment[],
  id: string,
): Omit<Citation, "id" | "number"> | null {
  const [label, blockId] = id.split(".");
  for (const item of context) {
    if (blockId && isSource(item) && item.label === label) {
      const block = item.blocks.find((b) => b.id === blockId);
      const { title, tabId, source } = item;
      if (block) return { ...source, page: item.id, title, tabId, text: block.text };
    }
    const kept = !blockId && item.kind === "note" && item.sources.find((s) => s.id === id);
    if (kept) {
      const { url, title, capturedAt, excerpt } = kept;
      return { url, title, capturedAt, page: url, text: excerpt ?? "", tabId: null };
    }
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
 * note, and a source from the person's own notes keeps its id. Ids that were
 * never sent are dropped, so a note never cites nothing.
 */
export function toNote(
  text: string,
  context: ContextAttachment[],
): { body: string; sources: PageSource[] } {
  const sources = new Map<string, PageSource>();
  for (const c of citations(text, context).found) {
    const excerpt = [...c.text].slice(0, MAX_EXCERPT).join("");
    sources.set(c.id, {
      id: c.id.includes(".") ? sourceId() : c.id,
      url: c.url,
      title: c.title,
      capturedAt: c.capturedAt,
      excerpt: excerpt || null,
    });
  }
  // The space before a marker goes too, so nothing is left hanging before a full stop.
  // Code spans and fenced blocks stay untouched.
  const body = text.replace(
    new RegExp(`(${CODE.source})| *(?:${ANY.source})`, "gm"),
    (
      match,
      code: string | undefined,
      _fence: string | undefined,
      _ticks: string | undefined,
      read: string | undefined,
      kept: string | undefined,
    ) => {
      if (code !== undefined) return match;
      return idsIn(read, kept)
        .flatMap((id) => (sources.has(id) ? [`[^${sources.get(id)?.id}]`] : []))
        .join("");
    },
  );
  return { body: body.trim(), sources: [...sources.values()] };
}

/** A reply as the brief for a build, with the passages it points to. */
export function briefFrom(run: AgentRun): ContextAttachment {
  const { body, sources } = toNote(replyText(run), run.context);
  // Its own heading says more than the question that led to it.
  const heading = /^#{1,6}[ \t]+(.*\w.*)$/m.exec(withoutCode(body))?.[1]?.replace(/[*_`#]+/g, "");
  const title = firstLine(heading ?? run.text);
  return { kind: "note", id: run.id, title, content: body, sources };
}

export const runCitations = (run: AgentRun, text: string) => citations(text, run.context);
