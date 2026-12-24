import { describe, expect, it } from "vitest";
import { citations, citedIds, findPassage, toNote } from "./citations";
import { page } from "./fixtures";

const sent = [page("S1", ["First.", "Second.", "Third.", "Fourth."]), page("S2", ["Other."])];

describe("ids a reply may cite", () => {
  it("finds S1.p4 when that passage was sent", () => {
    expect(findPassage(sent, "S1.p4")?.text).toBe("Fourth.");
    const { found, missing } = citations("It dries [S1.p4].", sent);
    expect(found).toMatchObject([{ number: 1, id: "S1.p4", text: "Fourth." }]);
    expect(missing).toEqual([]);
  });

  it("reads a list joined with commas or semicolons, once each", () => {
    expect(citedIds("See [S1.p4; S2.p1, S1.p4].")).toEqual(["S1.p4", "S2.p1"]);
    const { found } = citations("See [S1.p4; S2.p1].", sent);
    expect(found.map((c) => [c.number, c.id])).toEqual([
      [1, "S1.p4"],
      [2, "S2.p1"],
    ]);
  });

  it("does not treat a bare id, a short note marker, or an unsent passage as a source", () => {
    expect(citedIds("S1.p4 and [^abc] and [^abc123]")).toEqual(["abc123"]);
    expect(citations("S1.p4", sent).found).toEqual([]);
    expect(citations("[S1.p5]", sent).missing).toEqual(["S1.p5"]);
  });

  it("turns S1.p4 into a notebook marker and keeps the fourth passage", () => {
    const { body, sources } = toNote("Low water [S1.p4].", sent);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ excerpt: "Fourth.", url: "https://s1.example.com/" });
    expect(body).toBe(`Low water[^${sources[0]?.id}].`);
  });
});
