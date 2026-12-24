import type { NoteTarget } from "../../lib/contracts";

export type Action = Exclude<NoteTarget["action"], "compare">;

const MARKERS =
  "Keep each citation marker, such as [^abc123], beside the claim it supports. Drop a marker only when you drop its claim, and never make one up.";

const text = (what: string): Record<Exclude<Action, "ask">, string> => ({
  rewrite: `Rewrite ${what} so it is clearer and shorter. Keep its meaning, its facts and its language. ${MARKERS} Answer only with the new text, ready to take the place of the old one.`,
  brief: `Turn ${what} into a brief for whoever will build it. Give it four parts, each with a bold title: Goal, What should change, Constraints, How to check it. Use only what is written there, and write "Not decided" where it says nothing. ${MARKERS} Answer only with the brief.`,
  explain: `Explain ${what} in plain words. Say what it means and why it matters there. ${MARKERS} Answer only with the explanation.`,
  summary: `Summarize ${what} in a few short points. Include only what it says. ${MARKERS} Answer only with the summary.`,
});

/** What Nagi asks on the person's behalf. They see the same words in the conversation. */
export const REQUESTS = {
  passage: text("the selected part of my notebook page"),
  page: text("my notebook page"),
};

/** What a finished reply is called above its text. */
export const REPLY_TITLES: Record<Exclude<Action, "ask">, string> = {
  rewrite: "Rewritten passage",
  brief: "Brief",
  explain: "Explanation",
  summary: "Summary",
};
