import type { Chosen } from "../../lib/commands/research";
import { beginWith, wayOf } from "./ways";

export const UNTITLED = "Untitled research";
const MAX_TITLE = 64;
const shorten = (text: string) => {
  if (text.length <= MAX_TITLE) return text;
  const cut = text.slice(0, MAX_TITLE);
  // Languages without spaces are cut where they are too long.
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > MAX_TITLE / 2 ? end : MAX_TITLE - 1).replace(/[\s,;:.(–-]+$/, "")}…`;
};

/** A name for a research: the question, or as much of it as a cover has room for. */
export function titleFrom(text: string, chosen: readonly Pick<Chosen, "title">[] = []): string {
  const way = wayOf(text);
  const own = way ? beginWith(way, text).replace(way.text, "") : text;
  const line =
    own
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  if (!line) {
    const [first] = chosen;
    if (!way || !first) return UNTITLED;
    const more = chosen.length > 1 ? ` and ${chosen.length - 1} more` : "";
    return `${shorten(`${way.title} ${first.title}`)}${more}`;
  }
  // The first sentence, when there is more. "e.g. this" is not the end of one.
  const [sentence = line] = line.match(/^.{8,}?(?:[.?!](?=\s+\p{Lu}|\s*$)|[。？！])/u) ?? [];
  const title = shorten(sentence.length <= MAX_TITLE ? sentence : line).replace(/(?<!\.)\.$/, "");
  return title.charAt(0).toLocaleUpperCase() + title.slice(1);
}
