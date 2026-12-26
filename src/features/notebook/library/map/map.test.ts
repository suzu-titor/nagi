// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PageCard } from "../../../../lib/contracts";
import { allOf, boundsOf, held, lightAt, reveal, zoomed } from "./camera";
import { type Graph, graphOf, describe as say, sizeOf } from "./graph";
import { createFinder, step } from "./keys";
import { createLayout, type Places } from "./layout";
import { namesWithRoom } from "./names";
import { keepPlaces, layoutFor } from "./settled";

const book = (id: string, title = id) => ({ id, title, color: "blue", symbol: "wave" }) as const;
type Card = Pick<PageCard, "id" | "notebookId" | "title" | "links" | "template">;
const card = (id: string, links: string[] = [], more: Partial<Card> = {}): Card => ({
  ...{ id, notebookId: "a", title: id, links, template: false },
  ...more,
});
const names = (graph: Graph) => graph.lights.map((l) => l.id);
const links = (graph: Graph) => {
  const all: string[] = [];
  for (let l = 0; l < graph.ends.length; l += 2) {
    const pair = [graph.ends[l], graph.ends[l + 1]].map((i) => graph.lights[i as number]?.id);
    all.push(pair.sort().join("-"));
  }
  return all.sort();
};

describe("the pages and links of the map", () => {
  it("leaves out templates, pages of no notebook and links that lead nowhere", () => {
    const graph = graphOf(
      [
        card("p", ["q", "gone", "form", "p", "lost"]),
        card("q", ["p"]),
        card("form", ["p"], { template: true }),
        card("lost", [], { notebookId: "deleted" }),
      ],
      [book("a")],
    );
    expect(names(graph)).toEqual(["p", "q"]);
    // Both point to each other, which is one line.
    expect(links(graph)).toEqual(["p-q"]);
    expect(graph.near).toEqual([[1], [0]]);
  });

  it("goes by notebook and then by name, and gives both of them words", () => {
    const graph = graphOf(
      [
        card("n10", [], { title: "Page 10" }),
        card("n2", ["m"], { title: "Page 2" }),
        card("m", [], { notebookId: "b", title: "" }),
      ],
      [book("b", "Beacons"), book("empty"), book("a", "Atlas")],
    );
    expect(names(graph)).toEqual(["m", "n2", "n10"]);
    expect(graph.lights.map((l) => l.group)).toEqual([0, 1, 1]);
    expect(say(graph, 0)).toBe("Untitled, in Beacons, linked with Page 2");
    expect(say(graph, 2)).toBe("Page 10, in Atlas, no links");
  });

  it("names five neighbours and counts the others", () => {
    const many = Array.from({ length: 7 }, (_, i) => card(`n${i}`, ["z"]));
    const graph = graphOf([...many, card("z")], [book("a")]);
    expect(say(graph, 7)).toBe("z, in a, linked with n0, n1, n2, n3, n4 and 2 more");
  });

  it("makes a light bigger with its links, to a limit", () => {
    expect(sizeOf(4)).toBeGreaterThan(sizeOf(1));
    expect(sizeOf(5000)).toBe(sizeOf(500));
  });
});

/** Two notebooks, each around a page that many point to. */
const harbour = (count = 60) =>
  graphOf(
    Array.from({ length: count }, (_, i) =>
      card(`n${i}`, i > 1 && i % 7 ? [`n${i % 2}`] : [], { notebookId: i % 2 ? "b" : "a" }),
    ),
    [book("a"), book("b")],
  );
const rest = (graph: Graph, wide?: number, places?: Places) => {
  const layout = createLayout(graph, wide, places);
  let ticks = 0;
  for (; !layout.settled() && ticks < 1000; ticks++) layout.tick();
  return { ...layout, ticks };
};
const apart = (l: { x: Float64Array; y: Float64Array }, a: number, b: number) =>
  Math.hypot((l.x[a] as number) - (l.x[b] as number), (l.y[a] as number) - (l.y[b] as number));

describe("where the lights come to rest", () => {
  it("ends, and is the same every time", () => {
    const graph = harbour();
    const [one, two] = [rest(graph), rest(graph)];
    expect(one.ticks).toBeLessThan(300);
    expect([...one.x]).toEqual([...two.x]);
    expect([...one.x, ...one.y].every(Number.isFinite)).toBe(true);
    const x = one.x[3];
    one.tick();
    expect(one.x[3]).toBe(x);
  });

  it("puts no light on another, even when all start in one place", () => {
    const graph = harbour();
    const same: Places = new Map(graph.lights.slice(1).map((l) => [l.id, [0, 0] as const]));
    for (const layout of [rest(graph), rest(graph, 1.6, same)]) {
      for (let a = 0; a < graph.lights.length; a++) {
        for (let b = 0; b < a; b++) {
          const sizes = [a, b].map((i) => sizeOf(graph.near[i]?.length ?? 0));
          expect(apart(layout, a, b)).toBeGreaterThan((sizes[0] as number) + (sizes[1] as number));
        }
      }
    }
  });

  it("draws linked pages together", () => {
    const graph = harbour();
    const layout = rest(graph);
    const mean = (all: number[]) => all.reduce((a, b) => a + b, 0) / all.length;
    const linked: number[] = [];
    for (let l = 0; l < graph.ends.length; l += 2) {
      linked.push(apart(layout, graph.ends[l] as number, graph.ends[l + 1] as number));
    }
    const any = graph.lights.flatMap((_, a) => graph.lights.map((__, b) => apart(layout, a, b)));
    expect(mean(linked)).toBeLessThan(mean(any) * 0.7);
  });

  it("follows the shape of the pane", () => {
    const shape = (wide: number) => {
      const b = boundsOf(rest(harbour(), wide).x, rest(harbour(), wide).y);
      return (b.right - b.left) / (b.bottom - b.top);
    };
    expect(shape(2)).toBeGreaterThan(shape(0.5));
  });

  it("does nothing without pages", () => {
    expect(rest(graphOf([], [])).ticks).toBe(0);
  });

  it("is found as it was left, and a new page appears beside its neighbour", () => {
    const graph = harbour(20);
    const layout = layoutFor("w1", graph, 1.6);
    keepPlaces("w1", graph, layout);
    expect(layoutFor("w1", graph, 1.6).settled()).toBe(false);
    while (!layout.settled()) layout.tick();
    keepPlaces("w1", graph, layout);
    const again = layoutFor("w1", graph, 1.6);
    expect(again.settled()).toBe(true);
    expect([...again.x]).toEqual([...layout.x]);
    expect(layoutFor("w2", graph, 1.6).settled()).toBe(false);

    const cards = graph.lights.map((l) => card(l.id, [], { notebookId: l.notebookId }));
    const more = graphOf([...cards, card("new", ["n4"])], [book("a"), book("b")]);
    const grown = layoutFor("w1", more, 1.6);
    const at = (id: string) => more.lights.findIndex((l) => l.id === id);
    expect(grown.settled()).toBe(false);
    expect(apart(grown, at("new"), at("n4"))).toBeCloseTo(30);
  });
});

describe("the view", () => {
  const size = { width: 1000, height: 600 };
  const wide = { left: -400, top: -300, right: 1400, bottom: 900 };

  it("holds everything, and does not blow up a few pages", () => {
    const c = allOf(wide, size);
    expect(wide.left * c.k + c.x).toBeGreaterThanOrEqual(0);
    expect(wide.right * c.k + c.x).toBeLessThanOrEqual(1000);
    expect(wide.bottom * c.k + c.y).toBeLessThanOrEqual(600);
    expect(allOf({ left: 5, top: 5, right: 5, bottom: 5 }, size).k).toBeLessThan(2);
  });

  it("keeps the place under the pointer while it comes closer, within limits", () => {
    const from = allOf(wide, size);
    const at = { x: 700, y: 200 };
    const to = zoomed(from, 2, at, from.k);
    expect((at.x - to.x) / to.k).toBeCloseTo((at.x - from.x) / from.k);
    expect(zoomed(from, 1e6, at, from.k).k).toBe(4);
    expect(zoomed(from, 1e-6, at, from.k).k).toBeCloseTo(from.k * 0.6);
  });

  it("cannot be lost by dragging", () => {
    const c = held({ k: 1, x: 99_999, y: -99_999 }, wide, size);
    expect(wide.left + c.x).toBeLessThan(1000);
    expect(wide.bottom + c.y).toBeGreaterThan(0);
  });

  it("moves for the keyboard only when the light is out of sight", () => {
    const c = allOf(wide, size);
    expect(reveal(c, { x: 1400, y: 900 }, size).x).toBeCloseTo(c.x);
    const near = { k: 4, x: 0, y: 0 };
    const moved = reveal(near, { x: 1400, y: 900 }, size);
    expect(1400 * 4 + moved.x).toBeLessThan(1000);
    expect(900 * 4 + moved.y).toBeLessThan(600);
  });

  it("finds the nearest light under the pointer, and none on open water", () => {
    const c = { k: 1, x: 0, y: 0 };
    const find = (x: number) => lightAt({ x, y: 0 }, c, [0, 20], [0, 0], () => 5);
    expect([find(8), find(13), find(60)]).toEqual([0, 1, null]);
  });
});

describe("names", () => {
  const size = { width: 600, height: 300 };
  const look = (at: Record<number, [number, number]>) => (i: number) => ({
    ...{ x: at[i]?.[0] ?? 0, y: at[i]?.[1] ?? 0, radius: 5, width: 100 },
  });

  it("stand to the right, to the left when only there is room, or not at all", () => {
    const places = { 0: [300, 100], 1: [330, 100], 2: [590, 200], 3: [900, 50] } as const;
    const at = look(places as unknown as Record<number, [number, number]>);
    const shown = namesWithRoom([0, 1, 2, 3], at, size);
    expect(shown.map(({ i, left }) => [i, left])).toEqual([
      [1, false],
      [0, true],
      [2, true],
    ]);
  });

  it("gives an important one its name over a smaller light", () => {
    const at = look({ 0: [300, 100], 1: [330, 100], 2: [270, 100] });
    expect(namesWithRoom([0, 1, 2], at, size).map((n) => n.i)).not.toContain(0);
    expect(namesWithRoom([0, 1, 2], at, size, 1)[0]).toEqual({ i: 0, left: false });
  });
});

describe("the keys", () => {
  it("move by one, by ten and to the ends, and stop there", () => {
    const go = (key: string, at: number) => step(key, at, 30);
    expect([go("ArrowDown", 3), go("ArrowUp", 0), go("PageDown", 25), go("End", 0)]).toEqual([
      4, 0, 29, 29,
    ]);
    expect(go("x", 3)).toBeUndefined();
  });

  it("find a page by the first letters of its name", () => {
    const titles = ["Sill", "Stations", "Sand", "Tides"];
    const find = createFinder();
    expect(find("s", titles, 0, 0)).toBe(1);
    expect(find("a", titles, 1, 100)).toBe(2);
    // Long after, it is a new word.
    expect(find("t", titles, 2, 5000)).toBe(3);
    expect(find("q", titles, 3, 9000)).toBe(3);
    expect(find(" ", titles, 3, 20_000)).toBeUndefined();
    expect(find("Enter", titles, 3, 20_000)).toBeUndefined();
  });
});
