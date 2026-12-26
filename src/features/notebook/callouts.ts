/** `> [!note] Title` and the lines under it, as Obsidian writes them. */
export const KINDS = ["note", "tip", "question", "warning", "toggle"] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_NAMES: Record<Kind, string> = {
  note: "Note",
  tip: "Tip",
  question: "Question",
  warning: "Warning",
  toggle: "Toggle",
};

const OTHERS: Record<string, Kind> = {
  hint: "tip",
  important: "tip",
  success: "tip",
  check: "tip",
  done: "tip",
  help: "question",
  faq: "question",
  caution: "warning",
  attention: "warning",
  danger: "warning",
  error: "warning",
  bug: "warning",
  failure: "warning",
  fail: "warning",
  missing: "warning",
};

/** The look for a word between `[!` and `]`. What Nagi does not know is a note. */
export function kindOf(word: string): Kind {
  const name = word.toLowerCase();
  return KINDS.find((k) => k === name) ?? OTHERS[name] ?? "note";
}

/** The first line: what is before the mark, the word, the sign for folding, and the title. */
export const CALLOUT = /^( {0,3}> ?)\[!([\w-]{1,24})\]([+-]?)(?:[ \t]+(.*)|[ \t]*)$/;
