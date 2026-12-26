/** The ways to start from sources without writing anything oneself. */
import { COMPARE } from "./ask";

/** Ways to begin that are only words, so they can be changed before they are sent. */
export const WAYS = [
  {
    name: "Summarize",
    title: "Summary of",
    least: 1,
    text: "Summarize these sources: what matters most in each, and what they say together",
  },
  { name: "Compare", title: "Comparing", least: 2, text: COMPARE },
  {
    name: "Find the open questions",
    title: "Open questions in",
    least: 1,
    text: "Find the open questions in these sources: what they leave out, and where they are not sure",
  },
  {
    name: "Outline",
    title: "Outline from",
    least: 1,
    text: "Write an outline from these sources, with the points in the order a reader needs them",
  },
] as const;
export type Way = (typeof WAYS)[number];

export const wayOf = (text: string): Way | undefined => WAYS.find((w) => text.includes(w.text));
/** What someone wrote themselves stays, above the words of the way that was chosen. */
export function beginWith(way: Way, text: string): string {
  const own = WAYS.reduce((left, w) => left.replace(w.text, ""), text).trim();
  return [own, way.text].filter(Boolean).join("\n");
}
