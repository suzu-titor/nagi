import { describe, expect, it } from "vitest";
import { count, day } from "./dates";
import { find, matchingLine, plain } from "./match";

const marked = (body: string, query: string) => {
  const line = matchingLine(body, query);
  return [line.before, line.match, line.after];
};

describe("the matching line of a search", () => {
  it("is the line with the words, read without its Markdown marks", () => {
    const body = "## Tides\n\nA list:\n- [ ] Ask the **harbour** office[^abc123] today";
    expect(marked(body, "HARBOUR")).toEqual(["Ask the ", "harbour", " office today"]);
  });

  it("reads links, quotes and numbered lines as words", () => {
    expect(plain("> See [the guide](https://example.com/a)")).toBe("See the guide");
    expect(plain("3. Third `thing`")).toBe("Third thing");
    expect(plain("---")).toBe("");
  });

  it("is the first line when the words are only in the title", () => {
    expect(marked("# First\nsecond", "nowhere")).toEqual(["First", "", ""]);
    expect(marked("", "nowhere")).toEqual(["", "", ""]);
  });

  it("keeps the words in sight when they come late in a long line", () => {
    const line = matchingLine(`${"water ".repeat(40)}sill at last`, "sill");
    expect(line.before.startsWith("…")).toBe(true);
    expect(line.before.length).toBeLessThan(40);
    expect(line.match).toBe("sill");
  });

  it("marks the right letters when lowercasing makes a word longer", () => {
    const title = "İstanbul'da gelgit";
    expect(title.slice(...(find(title, "gelgit") as [number, number]))).toBe("gelgit");
    expect(marked(title, "da gel")).toEqual(["İstanbul'", "da gel", "git"]);
  });

  it("finds Japanese text and never cuts a character in half", () => {
    const body = `${"潮".repeat(20)}${"𠮷".repeat(40)}満潮の時刻`;
    const line = matchingLine(body, "満潮");
    expect(line.match).toBe("満潮");
    expect(line.before).not.toMatch(/^…[\udc00-\udfff]/);
  });
});

describe("what the list says about a notebook", () => {
  const now = new Date(2026, 11, 24, 15).getTime();
  const at = (month: number, date: number, year = 2026) => new Date(year, month, date, 9).getTime();

  it("names recent days and dates older ones", () => {
    expect(day(at(11, 24), now)).toBe("Today");
    expect(day(at(11, 23), now)).toBe("Yesterday");
    expect(day(at(11, 21), now)).toBe(
      new Date(at(11, 21)).toLocaleDateString([], { weekday: "long" }),
    );
    expect(day(at(11, 3), now)).not.toContain("2026");
    expect(day(at(11, 3, 2025), now)).toContain("2025");
  });

  it("counts pages in words", () => {
    expect([count(0), count(1), count(12)]).toEqual(["No pages", "1 page", "12 pages"]);
  });
});
