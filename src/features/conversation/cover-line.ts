/**
 * The last line of a first answer in Research, which names the notebook. It is asked for along
 * with the question, so naming costs no message of its own, and is never shown as an answer.
 */
import { COVER_CHOICES, type Look, readLook } from "../notebook/library/naming";

export const NAME_IT = `

---
Nagi, a browser, starts a notebook with this message. After your whole reply, add one last line in exactly this form. Nagi hides it and uses it for the cover of the notebook:
<!-- cover: a title of at most six words | colour | symbol -->
The title says what the research is about, in the language of the question, and does not repeat the question. ${COVER_CHOICES}`;

/** Also the beginning of it, while it is still arriving. */
const LINE = /\s*<!--(?:(?!-->)[\s\S])*(?:-->)?\s*$/;
export const withoutCover = (text: string) =>
  text.includes("<!--") ? text.replace(LINE, "") : text;

export function coverIn(reply: string): ({ title: string } & Look) | null {
  const line = /<!--\s*cover:\s*([^|>]+)\|([^>]*?)-->\s*$/i.exec(reply);
  const title = line?.[1]?.replace(/^["“*\s]+|["”*\s.]+$/g, "").slice(0, 80);
  return title ? { title, ...readLook(line?.[2] ?? "") } : null;
}
