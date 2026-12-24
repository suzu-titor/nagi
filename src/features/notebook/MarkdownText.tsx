import { isSafeOpenUrl, renderMarkdown } from "./markdown";
import "./markdown.css";

/** Sanitised Markdown. Links open as ordinary tabs instead of leaving the interface. */
export function MarkdownText(props: {
  source: string;
  class: string;
  onOpenUrl: (url: string) => void;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link inside also raises a click
    // biome-ignore lint/a11y/noStaticElementInteractions: only the links inside are interactive
    <div
      class={`md ${props.class}`}
      innerHTML={renderMarkdown(props.source)}
      onClick={(event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute("href");
        if (href && isSafeOpenUrl(href)) props.onOpenUrl(href);
      }}
    />
  );
}
