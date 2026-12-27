/** Colours for code in a text, with the parsers the editor has. Loaded when code is first shown. */
import { cssLanguage } from "@codemirror/lang-css";
import { htmlLanguage } from "@codemirror/lang-html";
import {
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from "@codemirror/lang-javascript";
import { jsonLanguage } from "@codemirror/lang-json";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import type { Language } from "@codemirror/language";
import { highlightTree, tags as t, tagHighlighter } from "@lezer/highlight";
// The colours themselves, which the editor uses too.
import "../build/build.css";

const colors = tagHighlighter([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], class: "code-keyword" },
  { tag: [t.string, t.special(t.string), t.regexp], class: "code-string" },
  { tag: [t.number, t.bool, t.null, t.atom], class: "code-number" },
  { tag: [t.comment, t.meta], class: "code-comment" },
  { tag: [t.typeName, t.className, t.tagName], class: "code-type" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.attributeName],
    class: "code-name",
  },
  { tag: t.heading, class: "code-heading" },
]);

const LANGUAGES: Record<string, Language> = {
  js: javascriptLanguage,
  mjs: javascriptLanguage,
  cjs: javascriptLanguage,
  javascript: javascriptLanguage,
  jsx: jsxLanguage,
  ts: typescriptLanguage,
  mts: typescriptLanguage,
  cts: typescriptLanguage,
  typescript: typescriptLanguage,
  tsx: tsxLanguage,
  json: jsonLanguage,
  jsonc: jsonLanguage,
  json5: jsonLanguage,
  css: cssLanguage,
  scss: cssLanguage,
  less: cssLanguage,
  html: htmlLanguage,
  svg: htmlLanguage,
  xml: htmlLanguage,
  vue: htmlLanguage,
  md: markdownLanguage,
  markdown: markdownLanguage,
  py: pythonLanguage,
  python: pythonLanguage,
  rs: rustLanguage,
  rust: rustLanguage,
};

type Piece = [text: string, name: string];

function pieces(code: string, language: string): Piece[] {
  if (language === "diff" || language === "patch") {
    return code.split(/(?<=\n)/).map((line) => {
      if (/^(?:\+(?!\+\+)|-(?!--))/.test(line))
        return [line, line[0] === "+" ? "code-added" : "code-removed"];
      return [line, line.startsWith("@@") ? "code-comment" : ""];
    });
  }
  const parser = LANGUAGES[language]?.parser;
  if (!parser) return [[code, ""]];
  const out: Piece[] = [];
  let at = 0;
  highlightTree(parser.parse(code), colors, (from, to, name) => {
    if (from > at) out.push([code.slice(at, from), ""]);
    out.push([code.slice(from, to), name]);
    at = to;
  });
  if (at < code.length) out.push([code.slice(at), ""]);
  return out;
}

const KEPT = 200;
/** A reply is drawn again with every few words, and its finished blocks stay the same. */
const kept = new Map<string, Piece[]>();

export function paint(el: HTMLElement, language: string): void {
  const code = el.textContent ?? "";
  const key = `${language}\n${code}`;
  const found = kept.get(key) ?? pieces(code, language);
  kept.delete(key);
  kept.set(key, found);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
  el.replaceChildren(
    ...found.map(([text, name]) => {
      if (!name) return document.createTextNode(text);
      const span = document.createElement("span");
      span.className = name;
      span.textContent = text;
      return span;
    }),
  );
}
