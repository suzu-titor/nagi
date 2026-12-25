/** Turns a file or a notebook page into the blocks that a source is kept as. */
import type { SourceText } from "../../lib/commands/research";
import type { PageBlock } from "../../lib/contracts";

/** The core takes no more than this. */
const MAX_BLOCKS = 5_000;
const MAX_CHARS = 500_000;
/** Lines of code that belong together stay in one block, up to about this much. */
const CODE_CHARS = 1_200;

type Part = Pick<PageBlock, "kind" | "level" | "text">;

/** Markup that only says how words look. The words stay. */
const plain = (text: string) =>
  text
    .replace(/\[\^[a-z0-9]{1,40}\]/gi, "")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*\n]*\S)\*(?![\w*])/g, "$1")
    .replace(/(?<!`)`([^`\n]+)`(?!`)/g, "$1");

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const QUOTE = /^ {0,3}> ?/;
const ROW = /^[ \t]*\|.*\|[ \t]*$/;
const RULE_ROW = /^[\s|:-]+$/;

const kindOf = (line: string): "list" | "quote" | "table" | "paragraph" =>
  ITEM.test(line) ? "list" : QUOTE.test(line) ? "quote" : ROW.test(line) ? "table" : "paragraph";

function textOf(kind: Part["kind"], lines: string[]): string {
  if (kind === "table") {
    return lines
      .filter((l) => !RULE_ROW.test(l))
      .map((l) =>
        plain(
          l
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim())
            .join(" | "),
        ),
      )
      .join("\n");
  }
  if (kind === "quote") return plain(lines.map((l) => l.replace(QUOTE, "")).join("\n"));
  if (kind === "list") return plain(lines.join("\n"));
  return plain(lines.map((l) => l.trim()).join(" "));
}

function fromMarkdown(text: string): Part[] {
  const parts: Part[] = [];
  let held: string[] = [];
  let kind: ReturnType<typeof kindOf> = "paragraph";
  const flush = () => {
    const said = textOf(kind, held).trim();
    if (said) parts.push({ kind, level: null, text: said });
    held = [];
  };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fence = FENCE.exec(line)?.[1];
    const heading = HEADING.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !lines[i]?.trim().startsWith(fence); i += 1) {
        code.push(lines[i] ?? "");
      }
      if (code.join("").trim()) parts.push({ kind: "code", level: null, text: code.join("\n") });
    } else if (heading) {
      flush();
      const said = plain(heading[2] ?? "").trim();
      if (said) parts.push({ kind: "heading", level: heading[1]?.length ?? 2, text: said });
    } else if (!line.trim()) flush();
    else {
      const next = kindOf(line);
      // An indented line goes on with the item above it.
      const goesOn = next === kind || (kind === "list" && next === "paragraph");
      if (held.length && !goesOn) flush();
      if (!held.length) kind = next;
      held.push(line);
    }
  }
  flush();
  return parts;
}

const fromText = (text: string): Part[] =>
  text
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/^\n+|\s+$/g, ""))
    .filter((p) => p.trim())
    .map((p) => ({ kind: "paragraph", level: null, text: p }));

/** Split at empty lines, so a function mostly stays in one piece. */
function fromCode(text: string): Part[] {
  const parts: Part[] = [];
  let held = "";
  const flush = () => {
    const said = held.replace(/^\n+|\s+$/g, "");
    if (said) parts.push({ kind: "code", level: null, text: said });
    held = "";
  };
  for (const chunk of text.split(/\n(?=[ \t]*\n)/)) {
    if (held && held.length + chunk.length > CODE_CHARS) flush();
    held += `${held ? "\n" : ""}${chunk}`;
  }
  flush();
  return parts;
}

export type TextKind = "markdown" | "text" | "code";
export function textKind(path: string): TextKind {
  if (/\.(md|markdown|mdx)$/i.test(path)) return "markdown";
  return /\.(txt|text|log|rst|adoc)$/i.test(path) || !/\.[^./]+$/.test(path) ? "text" : "code";
}

export function keptText(text: string, kind: TextKind): SourceText {
  const even = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const parts = { markdown: fromMarkdown, text: fromText, code: fromCode }[kind](even);
  const blocks: PageBlock[] = [];
  let room = MAX_CHARS;
  for (const part of parts) {
    room -= part.text.length;
    if (room < 0 || blocks.length === MAX_BLOCKS) break;
    blocks.push({ id: `p${blocks.length + 1}`, ...part });
  }
  const truncated = blocks.length < parts.length;
  return { capturedAt: Date.now(), blocks, omitted: { truncated, frames: 0, fields: 0 } };
}

export const noText = (): SourceText => ({
  capturedAt: Date.now(),
  blocks: [],
  omitted: { truncated: false, frames: 0, fields: 0 },
});
