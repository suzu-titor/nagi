/**
 * What is named with "@" in a message to Build: files, folders and other conversations. The
 * words stay in the text, and what they name goes along as long as they stand there.
 */
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { isActive, isTalk, replyText, TALK } from "./turn";

type Item = ContextAttachment;

/** The words that stand for it in the text, or null for what is attached another way. */
export function nameOf(item: Item): string | null {
  if (item.kind === "path") return `@${item.path}`;
  return isTalk(item) ? `@${item.title}` : null;
}

export interface Typing {
  /** Where the "@" is. */
  start: number;
  query: string;
}
/** What the caret is naming, if anything. The "@" in an address or a package is not one. */
export function namingAt(text: string, caret: number): Typing | null {
  const found = /(^|[\s([{"'])@([^\s@"']{0,200})$/.exec(text.slice(0, caret));
  return found ? { start: found.index + (found[1]?.length ?? 0), query: found[2] ?? "" } : null;
}

export interface Span {
  from: number;
  to: number;
  key: string;
}
/** A name ends where the word does, so "src/tide.ts" is not found inside "src/tide.tsx". */
const ENDS = /^(?:$|[\s,;:!?)\]}"'’]|\.(?:$|[\s)\]}"'’]))/;

/** Where the attached things are named, in order. `words` stand for themselves, as skills do. */
export function namedIn(
  text: string,
  items: readonly Item[],
  words: readonly string[] = [],
): Span[] {
  const spans: Span[] = [];
  const names = items
    .flatMap((item) => {
      const name = nameOf(item);
      return name ? [{ name, key: `${item.kind}:${item.id}` }] : [];
    })
    .concat(words.map((name) => ({ name, key: name })))
    .sort((a, b) => b.name.length - a.name.length);
  for (const { name, key } of names) {
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      const to = at + name.length;
      const free = !spans.some((s) => at < s.to && to > s.from);
      if (free && ENDS.test(text.slice(to, to + 2))) spans.push({ from: at, to, key });
    }
  }
  return spans.sort((a, b) => a.from - b.from);
}

/** What is left once the words changed: what was named there and is not any more goes. */
export function afterEdit(before: string, after: string, items: readonly Item[]): Item[] {
  const keys = (text: string) => new Set(namedIn(text, items).map((s) => s.key));
  const [had, has] = [keys(before), keys(after)];
  return items.filter((i) => !had.has(`${i.kind}:${i.id}`) || has.has(`${i.kind}:${i.id}`));
}

/** The text in pieces, so that what it names can be shown as such. */
export function pieces(
  text: string,
  items: readonly Item[],
  words: readonly string[] = [],
): { text: string; named: boolean }[] {
  const out: { text: string; named: boolean }[] = [];
  let at = 0;
  for (const { from, to } of namedIn(text, items, words)) {
    if (from > at) out.push({ text: text.slice(at, from), named: false });
    out.push({ text: text.slice(from, to), named: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), named: false });
  return out;
}

/** The core marks a folder with a slash at its end. */
export function pathItem(found: string): Extract<Item, { kind: "path" }> {
  const folder = /[/\\]$/.test(found);
  const path = found.replace(/[/\\]+$/, "");
  const title = path.split(/[/\\]/).at(-1) || path;
  return { kind: "path", id: path, title, path, folder };
}

/** Of another conversation, at most this much goes along: its end, where it got to. */
const MAX_TALK = 24_000;

/** What was said in another conversation, for a message here. */
export function talkItem(thread: { id: string; title: string }, runs: AgentRun[]): Item {
  const said = runs
    .filter((r) => !isActive(r.state))
    .map((r) => `Request:\n${r.text.trim()}\n\nReply:\n${replyText(r) || "(none)"}`)
    .join("\n\n");
  const content = said.length > MAX_TALK ? `[…]\n${said.slice(-MAX_TALK)}` : said;
  const title = thread.title.replace(/\s+/g, " ").trim();
  return { kind: "note", id: `${TALK}${thread.id}`, title, content, sources: [] };
}
