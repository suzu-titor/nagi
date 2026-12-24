import { describe, expect, it } from "vitest";
import { citations, toNote } from "./citations";
import { page } from "./fixtures";

const sent = [page("S1", ["First.", "Second."]), page("S2", ["Other page."])];

describe("citations", () => {
  it("numbers passages in the order they are cited, once each", () => {
    const { found } = citations("B [S1.p2]. A [S2.p1, S1.p2]. C [S1.p1].", sent);
    expect(found.map((c) => [c.number, c.id])).toEqual([
      [1, "S1.p2"],
      [2, "S2.p1"],
      [3, "S1.p1"],
    ]);
  });

  it("never turns an id that was not sent into a source", () => {
    const { found, missing } = citations("Sure [S1.p9], or [S7.p1].", sent);
    expect(found).toEqual([]);
    expect(missing).toEqual(["S1.p9", "S7.p1"]);
  });
});

describe("saving a reply to the notebook", () => {
  it("keeps the passage, its page and its date with the text", () => {
    const { body, sources } = toNote("It dries [S1.p2].", sent);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ url: "https://s1.example.com/", excerpt: "Second." });
    expect(body).toBe(`It dries[^${sources[0]?.id}].`);
  });

  it("drops ids that point nowhere", () => {
    expect(toNote("Sure [S9.p9].", sent)).toEqual({ body: "Sure.", sources: [] });
  });
});
