// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Field, PageCard } from "../../../lib/contracts";
import { columnsOf, groupOf, inNotebook, matching, NONE, sorted, wordsOf } from "./arranging";

const status: Field = {
  id: "status01",
  name: "Status",
  kind: "choice",
  options: [
    { id: "todo", name: "To do", color: "slate" },
    { id: "done", name: "Done", color: "green" },
  ],
};
const due: Field = { id: "due00001", name: "Due", kind: "date", options: [] };
const size: Field = { id: "size0001", name: "Size", kind: "number", options: [] };
const fields = [status, due, size];
const card = (id: string, position: number, patch: Partial<PageCard> = {}): PageCard => ({
  ...{ id, notebookId: "b1", title: id, position, createdAt: 1, updatedAt: position },
  ...{ tags: [], links: [], props: {}, template: false, day: null, tasks: [0, 0] },
  ...patch,
});
const cards = [
  card("Page 10", 0, { props: { status01: "done", size0001: 9 }, tags: ["harbour"] }),
  card("page 2", 1, { props: { status01: "todo", due00001: "2026-12-01" }, tasks: [1, 2] }),
  card("", 2),
  card("Arc", 3, { props: { status01: "gone", size0001: 10, due00001: "2025-01-01" } }),
];
const order = (list: PageCard[]) => list.map((c) => c.position);

it("leaves out templates and other notebooks", () => {
  const more = [card("x", 9, { template: true }), card("y", 8, { notebookId: "b2" }), ...cards];
  expect(order(inNotebook(more, "b1"))).toEqual([0, 1, 2, 3]);
});

describe("sorting", () => {
  const by = (sort: string, down?: boolean) => order(sorted(cards, fields, { sort, down }));
  it("goes by any column, with nothing last whichever way", () => {
    expect(by("title")).toEqual([3, 1, 0, 2]);
    expect(by("title", true)).toEqual([0, 1, 3, 2]);
    expect(by("status01")).toEqual([1, 0, 2, 3]);
    expect(by("due00001")).toEqual([3, 1, 0, 2]);
    expect(by("size0001", true)).toEqual([3, 0, 1, 2]);
    expect(by("tags")).toEqual([0, 1, 2, 3]);
    expect(by("tasks")).toEqual([1, 0, 2, 3]);
    expect(by("updated", true)).toEqual([3, 2, 1, 0]);
  });
  it("is the order of the notebook when the property is gone", () => {
    expect(by("nothing1")).toEqual([0, 1, 2, 3]);
  });
});

it("filters by title, tag and value, and needs every word", () => {
  const with_ = (query: string) => order(matching(cards, wordsOf(cards, fields), query));
  expect(with_("PAGE")).toEqual([0, 1]);
  expect(with_("page to do")).toEqual([1]);
  expect(with_("#harb")).toEqual([0]);
  expect(with_("untitled")).toEqual([2]);
  expect(with_("todo")).toEqual([]);
});

it("groups by an option, with a column for pages that have none", () => {
  const columns = columnsOf(cards, status);
  expect(columns.map((c) => [c.id, order(c.cards)])).toEqual([
    [NONE, [2, 3]],
    ["todo", [1]],
    ["done", [0]],
  ]);
  expect(groupOf(fields, { group: "due00001" })).toBe(status);
  expect(groupOf([due], {})).toBeUndefined();
});
