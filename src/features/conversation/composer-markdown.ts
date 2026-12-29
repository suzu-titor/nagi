/**
 * Live Markdown styling and continuing lists for Build's message box.
 * Preserves exact characters in order so the mirrored overlay never drifts from the textarea caret.
 */
import type { ContextAttachment } from "../../lib/contracts";
import { namedIn, type Span } from "./mentions";

export type MdKind =
  | "plain"
  | "named"
  | "heading"
  | "bold"
  | "italic"
  | "code"
  | "codeblock"
  | "fence"
  | "quote"
  | "marker";

export interface MdPiece {
  text: string;
  kind: MdKind;
}

const push = (out: MdPiece[], text: string, kind: MdKind) => {
  if (!text) return;
  const last = out.at(-1);
  if (last && last.kind === kind) last.text += text;
  else out.push({ text, kind });
};

/** Splits an inline run while keeping @mention spans intact. */
function tokenizeInline(
  line: string,
  lineStart: number,
  mentions: readonly Span[],
  base: MdKind,
  out: MdPiece[],
): void {
  const lineEnd = lineStart + line.length;
  const local = mentions.filter((m) => m.from >= lineStart && m.to <= lineEnd);
  let pos = 0;

  const emitChunk = (chunk: string) => {
    let i = 0;
    while (i < chunk.length) {
      // Inline code `...`
      if (chunk[i] === "`") {
        const close = chunk.indexOf("`", i + 1);
        if (close > i + 1) {
          push(out, "`", "marker");
          push(out, chunk.slice(i + 1, close), "code");
          push(out, "`", "marker");
          i = close + 1;
          continue;
        }
      }
      // Bold **...** or __...__
      const two = chunk.slice(i, i + 2);
      if (two === "**" || two === "__") {
        const close = chunk.indexOf(two, i + 2);
        if (close > i + 2 && !/\s/.test(chunk[i + 2] ?? "") && !/\s/.test(chunk[close - 1] ?? "")) {
          push(out, two, "marker");
          push(out, chunk.slice(i + 2, close), "bold");
          push(out, two, "marker");
          i = close + 2;
          continue;
        }
      }
      // Italic *...* or _..._ (avoid snake_case underscores inside words)
      const ch = chunk[i];
      if (
        (ch === "*" || ch === "_") &&
        chunk[i + 1] !== ch &&
        (ch === "*" || i === 0 || !/[\p{L}\p{N}]/u.test(chunk[i - 1] ?? ""))
      ) {
        let close = chunk.indexOf(ch, i + 1);
        while (close > i + 1 && ch === "_" && /[\p{L}\p{N}]/u.test(chunk[close + 1] ?? "")) {
          close = chunk.indexOf(ch, close + 1);
        }
        if (close > i + 1 && !/\s/.test(chunk[i + 1] ?? "") && !/\s/.test(chunk[close - 1] ?? "")) {
          push(out, ch, "marker");
          push(out, chunk.slice(i + 1, close), "italic");
          push(out, ch, "marker");
          i = close + 1;
          continue;
        }
      }
      push(out, ch ?? "", base);
      i += 1;
    }
  };

  for (const m of local) {
    const start = m.from - lineStart;
    const end = m.to - lineStart;
    if (start > pos) emitChunk(line.slice(pos, start));
    push(out, line.slice(start, end), "named");
    pos = end;
  }
  if (pos < line.length) emitChunk(line.slice(pos));
}

/** The text in styled pieces with every character kept. `words` are named too, as skills are. */
export function markdownPieces(
  text: string,
  items: readonly ContextAttachment[],
  words: readonly string[] = [],
): MdPiece[] {
  if (!text) return [];
  const mentions = namedIn(text, items, words);
  const out: MdPiece[] = [];
  let inFence = false;
  let offset = 0;
  const lines = text.split("\n");

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? "";
    const hasNewline = idx < lines.length - 1;

    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      push(out, line, "fence");
    } else if (inFence) {
      push(out, line, "codeblock");
    } else {
      const heading = /^(#{1,6}[ \t]+)(.*)$/.exec(line);
      const quote = /^([ \t]*>[ \t]?)(.*)$/.exec(line);
      const list = /^([ \t]*(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)(.*)$/.exec(line);
      if (heading) {
        const prefix = heading[1] ?? "";
        const rest = heading[2] ?? "";
        push(out, prefix, "marker");
        tokenizeInline(rest, offset + prefix.length, mentions, "heading", out);
      } else if (quote) {
        const prefix = quote[1] ?? "";
        const rest = quote[2] ?? "";
        push(out, prefix, "marker");
        tokenizeInline(rest, offset + prefix.length, mentions, "quote", out);
      } else if (list) {
        const prefix = list[1] ?? "";
        const rest = list[2] ?? "";
        push(out, prefix, "marker");
        tokenizeInline(rest, offset + prefix.length, mentions, "plain", out);
      } else {
        tokenizeInline(line, offset, mentions, "plain", out);
      }
    }

    if (hasNewline) push(out, "\n", inFence ? "codeblock" : "plain");
    offset += line.length + 1;
  }
  return out;
}

const LIST_LINE = /^([ \t]*)([-*+]|(\d+)\.)([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/;

/**
 * Continues a bullet, numbered, or task list when inserting a newline inside the box.
 * Pressing newline on an empty list item exits the list by clearing its marker.
 */
export function continueList(
  text: string,
  start: number,
  end: number,
): { text: string; caret: number } | null {
  if (start !== end) return null;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = text.indexOf("\n", start);
  const lineEnd = lineEndIdx < 0 ? text.length : lineEndIdx;
  const beforeCaret = text.slice(lineStart, start);
  const afterCaret = text.slice(start, lineEnd);
  const match = LIST_LINE.exec(beforeCaret);
  if (!match) return null;

  const indent = match[1] ?? "";
  const marker = match[2] ?? "-";
  const num = match[3];
  const space = match[4] ?? " ";
  const checkbox = match[5] ?? "";
  const bodyBefore = match[6] ?? "";

  // Empty list item: exit the list cleanly.
  if (!bodyBefore.trim() && !afterCaret.trim()) {
    const next = text.slice(0, lineStart) + text.slice(lineEnd);
    return { text: next, caret: lineStart };
  }

  const nextMarker = num ? `${Number(num) + 1}.` : marker;
  const nextBox = checkbox ? "[ ] " : "";
  const insertion = `\n${indent}${nextMarker}${space}${nextBox}`;
  const next = text.slice(0, start) + insertion + text.slice(end);
  return { text: next, caret: start + insertion.length };
}

/** Indents or outdents a list line by two spaces on Tab / Shift+Tab. */
export function indentListLine(
  text: string,
  start: number,
  end: number,
  outdent: boolean,
): { text: string; caret: number } | null {
  if (start !== end) return null;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = text.indexOf("\n", start);
  const lineEnd = lineEndIdx < 0 ? text.length : lineEndIdx;
  const line = text.slice(lineStart, lineEnd);
  if (!LIST_LINE.test(line)) return null;

  if (outdent) {
    const remove = line.startsWith("  ")
      ? 2
      : line.startsWith("\t") || line.startsWith(" ")
        ? 1
        : 0;
    if (remove === 0) return null;
    const next = text.slice(0, lineStart) + line.slice(remove) + text.slice(lineEnd);
    return { text: next, caret: Math.max(lineStart, start - remove) };
  }
  const next = `${text.slice(0, lineStart)}  ${line}${text.slice(lineEnd)}`;
  return { text: next, caret: start + 2 };
}
