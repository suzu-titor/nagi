/** The line around a link, as a person reads it: no Markdown, and the words themselves apart. */
import type { Mention } from "../../lib/contracts";
import { linkWords, PAGE_LINK } from "./cite";
import { type Line, plain } from "./library/match";

// Two signs that no text has, to find the words again when the marks are gone.
const FROM = "\ue000";
const TO = "\ue001";

/** Marks that `plain` leaves, because a search has to find the text between them. */
const quiet = (line: string) =>
  plain(line)
    // A quote may hold a list, a task or the name of a callout.
    .replace(/^(?:>\s?|[-*+]\s+)*(?:\[[ xX]\]\s+)?/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\[!\w+\][-+]?\s*/, "")
    .replace(/!(?=\ue000|\[)/g, "")
    .replace(/~~|==/g, "")
    .replace(/(^|[^\p{L}\p{N}])([*_])(?=\S)(.+?)\2(?![\p{L}\p{N}])/gu, "$1$3")
    // The cells of a table.
    .replace(/^\|\s*|\s*\|$/g, "")
    .replace(/\s*\|\s*/g, "  ")
    // The line was cut inside a link.
    .replace(/\[([^\]]*)(?:\]\([^)]*)?…$/, "$1…")
    .replace(/<[^>\s][^>]*>/g, "")
    .trim();

/** `titleOf` gives the pages that a line links to the name they have now, unless the words were chosen. */
export function mentionLine(
  { passage, text, linked }: Pick<Mention, "passage" | "text" | "linked">,
  titleOf: (id: string) => string | undefined,
): Line {
  const named = (part: string) =>
    part.replace(PAGE_LINK, (_, words: string, id: string, own?: string) =>
      linkWords(words, !!own, titleOf(id)),
    );
  const at = passage.indexOf(text);
  // A link longer than the line that is shown of it was cut.
  if (at < 0 || !text) return { before: quiet(named(passage)), match: "", after: "" };
  const words = linked ? named(text) : text;
  const marked = `${passage.slice(0, at)}${FROM}${words}${TO}${passage.slice(at + text.length)}`;
  const [before = "", rest = ""] = quiet(named(marked)).split(FROM);
  const [match = "", after = ""] = rest.split(TO);
  return { before, match, after };
}

/** Whether the line says nothing but the name that already stands above it. */
export const isBare = ({ before, after }: Line) => !/[\p{L}\p{N}]/u.test(before + after);
