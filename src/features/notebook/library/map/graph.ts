/** The pages of a project and the links among them, as the map draws them. */
import type { CoverColor, Notebook, PageCard } from "../../../../lib/contracts";
import { nameOf } from "../../pages";

export interface Light {
  id: string;
  notebookId: string;
  title: string;
  /** The notebook it is in, and the colour of its cover. */
  book: string;
  color: CoverColor;
  symbol: Notebook["symbol"];
  /** The place of its notebook among those that have pages. */
  group: number;
}

export interface Graph {
  /** By notebook, then by name: the order in which the keyboard goes through them. */
  lights: Light[];
  /** Two places in `lights` for each link, whichever of the pages it is written in. */
  ends: Uint32Array;
  /** For each light the places of those it is linked with. */
  near: number[][];
  groups: number;
}

type Card = Pick<PageCard, "id" | "notebookId" | "title" | "links" | "template">;
type Book = Pick<Notebook, "id" | "title" | "color" | "symbol">;

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function graphOf(cards: readonly Card[], books: readonly Book[]): Graph {
  const place = new Map(books.map((b, at) => [b.id, at]));
  const known = cards.filter((c) => !c.template && place.has(c.notebookId));
  const sorted = known
    .map((card) => ({ card, name: nameOf(card), at: place.get(card.notebookId) as number }))
    .sort((a, b) => a.at - b.at || compare(a.name, b.name));
  const groups = new Map<number, number>();
  const lights = sorted.map(({ card, name, at }) => {
    if (!groups.has(at)) groups.set(at, groups.size);
    const { title, color, symbol } = books[at] as Book;
    const { id, notebookId } = card;
    const group = groups.get(at) as number;
    return { id, notebookId, title: name, book: nameOf({ title }), color, symbol, group };
  });
  const where = new Map(lights.map((l, at) => [l.id, at]));
  const near = lights.map(() => new Set<number>());
  const ends: number[] = [];
  sorted.forEach(({ card }, from) => {
    for (const id of card.links) {
      const to = where.get(id);
      // Two pages that point to each other have one line, and a page has none to itself.
      if (to === undefined || to === from || near[from]?.has(to)) continue;
      near[from]?.add(to);
      near[to]?.add(from);
      ends.push(from, to);
    }
  });
  return {
    lights,
    ends: Uint32Array.from(ends),
    near: near.map((set) => [...set].sort((a, b) => a - b)),
    groups: groups.size,
  };
}

/** How big a light is: by area it grows with its links, and none is too small to hit. */
export const sizeOf = (links: number) => Math.min(3.6 + 1.7 * Math.sqrt(links), 15);

/** What a screen reader says of a light. The lines of the map are in these words. */
export function describe(graph: Graph, at: number): string {
  const light = graph.lights[at];
  if (!light) return "";
  const names = (graph.near[at] ?? []).map((n) => graph.lights[n]?.title ?? "");
  const said = names.slice(0, 5).join(", ");
  const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
  return `${light.title}, in ${light.book}, ${names.length ? `linked with ${said}${more}` : "no links"}`;
}
