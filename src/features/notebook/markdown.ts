import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  xhtmlOut: false,
});

md.validateLink = (url) => /^(https?:|mailto:)/i.test(url);

md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const rawAlt = token?.content || token?.attrGet("alt") || "Image";
  const alt = String(rawAlt).trim() || "Image";
  return `<span class="md-image">${md.utils.escapeHtml(alt)}</span>`;
};

const SAFE_HREF = /^(https?:|mailto:)/i;

let hooked = false;

function ensureHook(): void {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof Element) || node.tagName !== "A") return;
    const href = node.getAttribute("href") ?? "";
    if (!SAFE_HREF.test(href)) {
      node.removeAttribute("href");
      node.removeAttribute("target");
      return;
    }
    node.setAttribute("rel", "noopener noreferrer");
  });
}

/** Renders Markdown to HTML that is safe to put in the trusted UI. */
export function renderMarkdown(source: string): string {
  ensureHook();
  const raw = md.render(source);
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "img",
      "svg",
      "math",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "textarea",
      "button",
      "video",
      "audio",
      "source",
      "link",
      "meta",
      "base",
    ],
    FORBID_ATTR: ["style", "srcset"],
    ALLOW_DATA_ATTR: false,
  });
}

export function isSafeOpenUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
