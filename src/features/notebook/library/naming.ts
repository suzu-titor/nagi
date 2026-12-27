/** What an assistant is asked for when it names a notebook, and how its answer is read. */
import type { CoverColor, CoverSymbol } from "../../../lib/contracts";
import { COLOURS, SYMBOL_NAMES } from "./choices";

const COLOR_WORDS = COLOURS.map((c) => c.value).join(", ");
const SYMBOL_WORDS = Object.entries(SYMBOL_NAMES)
  .map(([id, name]) => (name.toLowerCase() === id ? id : `${id} (${name.toLowerCase()})`))
  .join(", ");
/** Both lists, for the words that ask for a cover. */
export const COVER_CHOICES = `The colour is one of: ${COLOR_WORDS}. The symbol is one of: ${SYMBOL_WORDS}. Choose what suits the subject best.`;

export interface Look {
  color: CoverColor | null;
  symbol: CoverSymbol | null;
}
/** Finds the two words in whatever way they were written. What is not in the lists is left out. */
export function readLook(said: string): Look {
  const words: string[] = said.toLowerCase().match(/[a-z]+/g) ?? [];
  return {
    color: COLOURS.find((c) => words.includes(c.value))?.value ?? null,
    symbol: (Object.keys(SYMBOL_NAMES) as CoverSymbol[]).find((s) => words.includes(s)) ?? null,
  };
}
