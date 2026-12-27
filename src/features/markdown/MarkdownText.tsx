import { createMemo, createRenderEffect } from "solid-js";
import { dress, press, unwrapped } from "./code-blocks";
import { fileIn } from "./files";
import { type CiteLookup, isSafeOpenUrl, renderMarkdown, taskPlaces } from "./markdown";
import "./markdown.css";

const PRESSED = '.md-box[role="checkbox"], .md-tag, .md-file';

/** Sanitised Markdown. Links open as ordinary tabs instead of leaving the interface. */
export function MarkdownText(props: {
  source: string;
  class: string;
  onOpenUrl: (url: string) => void;
  /** Without this, citations stay as the text they are. */
  cite?: CiteLookup;
  /** Gets the id of the cited source and the marker that was chosen. */
  onCite?: (id: string, marker: HTMLElement) => void;
  onOpenNote?: (id: string) => void;
  /** What a page is called now. A link to it says so, unless its words were chosen. */
  titleOf?: (id: string) => string | undefined;
  /** Without this, tags stay as the text they are. */
  onOpenTag?: (name: string) => void;
  /** Gets the place in the source of the character inside the brackets of a task. */
  onTick?: (at: number) => void;
  /** Code and tables can be copied, and code has its language and colours. */
  code?: boolean;
  /** Without this, file names stay as the text they are. */
  onOpenFile?: (path: string, line: number | null) => void;
}) {
  let root!: HTMLDivElement;
  // Drawn again only when the result differs, so a selection in it survives.
  const html = createMemo(() =>
    renderMarkdown(props.source, props.cite, {
      titleOf: props.titleOf,
      tags: !!props.onOpenTag,
      ticks: !!props.onTick,
      code: props.code,
      files: !!props.onOpenFile,
    }),
  );
  const boxes = () => [...root.querySelectorAll<HTMLElement>('.md-box[role="checkbox"]')];
  const folds = () => [...root.querySelectorAll("details")];

  /** What was opened stays open, and the keyboard stays on its box. */
  const draw = (next: string) => {
    const open = folds().map((f) => f.open !== f.hasAttribute("data-start"));
    const at = boxes().indexOf(document.activeElement as HTMLElement);
    const long = props.code ? unwrapped(root) : [];
    root.innerHTML = next;
    if (props.code) dress(root, long);
    // The sanitizer lets no page decide where the keyboard goes.
    for (const el of root.querySelectorAll<HTMLElement>(PRESSED)) el.tabIndex = 0;
    for (const [n, fold] of folds().entries()) {
      fold.toggleAttribute("data-start", fold.open);
      if (open[n]) fold.open = !fold.open;
    }
    if (at >= 0) boxes()[at]?.focus({ preventScroll: true });
  };

  const choose = (event: Event): boolean => {
    const target = event.target instanceof Element ? event.target : null;
    if (press(target)) return true;
    const link = target?.closest("a");
    const file = fileIn(target?.closest<HTMLElement>(".md-file")?.title ?? "");
    const tag = target?.closest(".md-tag");
    const box = target?.closest<HTMLElement>('.md-box[role="checkbox"]');
    if (box) {
      const at = taskPlaces(props.source)[boxes().indexOf(box)];
      if (at !== undefined) props.onTick?.(at);
    } else if (link) {
      const href = link.getAttribute("href") ?? "";
      const inside = /^nagi:(cite|note)\/(.+)$/.exec(href);
      if (inside?.[1] === "cite") props.onCite?.(inside[2] as string, link);
      else if (inside) props.onOpenNote?.(inside[2] as string);
      else if (isSafeOpenUrl(href)) props.onOpenUrl(href);
    } else if (file) props.onOpenFile?.(file.path, file.line);
    else if (tag) props.onOpenTag?.((tag.textContent ?? "").slice(1));
    else return false;
    event.preventDefault();
    return true;
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only what is inside is interactive
    <div
      class={`md ${props.class}`}
      ref={(el) => {
        root = el;
        createRenderEffect(() => draw(html()));
      }}
      onClick={choose}
      onKeyDown={(event) => {
        // Enter on a link raises a click by itself. A box and a tag are not made of one.
        const own = event.target instanceof Element && event.target.matches(PRESSED);
        if (own && (event.key === "Enter" || event.key === " ")) choose(event);
      }}
    />
  );
}
