import { createMemo } from "solid-js";
import { type CiteLookup, isSafeOpenUrl, renderMarkdown } from "./markdown";
import "./markdown.css";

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
}) {
  // Drawn again only when the result differs, so a selection in it survives.
  const html = createMemo(() => renderMarkdown(props.source, props.cite));
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link inside also raises a click
    // biome-ignore lint/a11y/noStaticElementInteractions: only the links inside are interactive
    <div
      class={`md ${props.class}`}
      innerHTML={html()}
      onClick={(event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute("href") ?? "";
        const inside = /^nagi:(cite|note)\/(.+)$/.exec(href);
        if (inside?.[1] === "cite") props.onCite?.(inside[2] as string, link);
        else if (inside) props.onOpenNote?.(inside[2] as string);
        else if (isSafeOpenUrl(href)) props.onOpenUrl(href);
      }}
    />
  );
}
