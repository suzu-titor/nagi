/** The commands typed with "/" in the message box. This file only reads what was typed. */
export interface SlashChoice {
  /** What is typed to find it. */
  word: string;
  label: string;
  note?: string;
  checked?: boolean;
  run: () => void;
}
export interface SlashCommand {
  name: string;
  note: string;
  /** Without choices, the command does what it says at once. */
  run?: () => void;
  choices?: () => SlashChoice[];
}

export interface Typed {
  /** Where the "/" is. */
  start: number;
  name: string;
  /** What follows the name after a space, or null while the name is being typed. */
  rest: string | null;
}

/** The command the caret is in, if any. A "/" inside a word, as in a path, is not one. */
export function typedCommand(text: string, caret: number): Typed | null {
  const found = /(^|\s)\/([a-z][\w:.-]*|)(?: ([^\s/]*))?$/i.exec(text.slice(0, caret));
  if (!found) return null;
  const [, before = "", name = "", rest] = found;
  return {
    start: found.index + before.length,
    name: name.toLowerCase(),
    rest: rest === undefined ? null : rest.toLowerCase(),
  };
}

export interface SlashOffer {
  typed: Typed;
  /** The command whose choices are listed, or null while commands are. */
  command: SlashCommand | null;
  items: { key: string; label: string; note?: string; checked?: boolean; pick: () => void }[];
}

/** What to offer for it. Null when nothing fits, so that ordinary text stays text. */
export function offerFor(
  typed: Typed | null,
  commands: SlashCommand[],
  /** Goes on to a command's choices. */
  enter: (command: SlashCommand) => void,
): SlashOffer | null {
  if (!typed) return null;
  if (typed.rest !== null) {
    const command = commands.find((c) => c.name === typed.name);
    const rest = typed.rest;
    const items = (command?.choices?.() ?? [])
      .filter((c) => c.word.toLowerCase().includes(rest) || c.label.toLowerCase().includes(rest))
      .map((c) => ({ key: c.word, label: c.label, note: c.note, checked: c.checked, pick: c.run }));
    return command && items.length > 0 ? { typed, command, items } : null;
  }
  const items = commands
    .filter((c) => c.name.startsWith(typed.name))
    .map((c) => ({
      ...{ key: c.name, label: `/${c.name}`, note: c.note },
      pick: () => (c.choices ? enter(c) : c.run?.()),
    }));
  return items.length > 0 ? { typed, command: null, items } : null;
}

/** The text without the command, and where the caret goes. */
export function without(text: string, typed: Typed, caret: number): { text: string; at: number } {
  const after = text.slice(caret).replace(/^ /, "");
  return { text: text.slice(0, typed.start) + after, at: typed.start };
}
