/** Which pages of a notebook are shown, in what order and in which column. Pure. */
import type { Arrangement, Choice, Field, PageCard, PropValue } from "../../../lib/contracts";
import { nameOf } from "../pages";
import { read, says } from "../props/values";

/** Arranged by one of these, or by the id of a property. */
export const BUILT_IN = { title: "Title", tags: "Tags", tasks: "Tasks", updated: "Changed" };

export const inNotebook = (cards: readonly PageCard[], notebookId: string): PageCard[] =>
  cards
    .filter((c) => c.notebookId === notebookId && !c.template)
    .sort((a, b) => a.position - b.position);

/** All the words a page can be found by. Reading them takes longer than looking through them. */
export const wordsOf = (cards: PageCard[], fields: readonly Field[]): string[] =>
  cards.map((card) => {
    const values = fields.map((f) => {
      const value = read(f, card.props[f.id]);
      // A tick is found by the name of its property.
      return value === true ? f.name : says(f, value);
    });
    return [nameOf(card), ...card.tags.map((t) => `#${t}`), ...values].join("\n").toLowerCase();
  });

/** Pages with every word of the query in their title, tags or values. */
export function matching(cards: PageCard[], words: string[], query: string): PageCard[] {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  return cards.filter((_, i) => wanted.every((word) => words[i]?.includes(word)));
}

const letters = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** What a page is sorted by. Nothing goes last, whichever way the rest goes. */
function keyFor(
  sort: string,
  field: Field | undefined,
): (card: PageCard) => string | number | null {
  if (sort === "title") return (c) => c.title.trim() || null;
  if (sort === "tags") return (c) => c.tags[0] ?? null;
  if (sort === "tasks") return (c) => (c.tasks[1] ? c.tasks[0] / c.tasks[1] : null);
  if (sort === "updated") return (c) => c.updatedAt;
  if (!field) return () => null;
  const order = new Map(field.options.map((o, i) => [o.id, i]));
  return (c) => {
    const value: PropValue | undefined = read(field, c.props[field.id]);
    if (value === undefined) return null;
    if (field.kind === "choice" || field.kind === "choices") {
      return order.get(String(Array.isArray(value) ? value[0] : value)) ?? null;
    }
    return typeof value === "number" ? value : value === true ? 1 : String(value);
  };
}

export function sorted(cards: PageCard[], fields: readonly Field[], how: Arrangement): PageCard[] {
  const { sort, down } = how;
  const field = fields.find((f) => f.id === sort);
  if (!sort || !(field || sort in BUILT_IN)) return cards;
  const key = keyFor(sort, field);
  const way = down ? -1 : 1;
  return cards
    .map((card) => ({ card, key: key(card) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) return Number(a.key === null) - Number(b.key === null);
      const order =
        typeof a.key === "number" && typeof b.key === "number"
          ? a.key - b.key
          : letters.compare(String(a.key), String(b.key));
      return order * way;
    })
    .map((entry) => entry.card);
}

/** The property whose options are the columns: the one that was chosen, or the first. */
export const groupOf = (fields: readonly Field[], how: Arrangement): Field | undefined => {
  const able = fields.filter((f) => f.kind === "choice");
  return able.find((f) => f.id === how.group) ?? able[0];
};

/** Stands for the column of pages without a value. */
export const NONE = "none";
export interface Column {
  id: string;
  option: Choice | null;
  cards: PageCard[];
}
export function columnsOf(cards: PageCard[], field: Field, noneLast = false): Column[] {
  const none: Column = { id: NONE, option: null, cards: [] };
  const all = field.options.map((option): Column => ({ id: option.id, option, cards: [] }));
  const byId = new Map(all.map((column) => [column.id, column]));
  for (const card of cards) {
    (byId.get(String(read(field, card.props[field.id]))) ?? none).cards.push(card);
  }
  return noneLast ? [...all, none] : [none, ...all];
}
