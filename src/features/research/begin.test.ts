// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ago } from "../notebook/library/dates";
import { titleFrom } from "./title";
import { beginWith, WAYS } from "./ways";

const [summarize, compare] = WAYS;

describe("a title from a question", () => {
  it.each([
    ["when does the sill dry?", "When does the sill dry?"],
    ["Find the sill. Then tell me when it dries.", "Find the sill"],
    ["\n  Tides   in\tMay \nand more", "Tides in May"],
    ["What about e.g. the ferry", "What about e.g. the ferry"],
    ["Is version 2.5 better than 3.1 for this?", "Is version 2.5 better than 3.1 for this?"],
    ["", "Untitled research"],
  ])("%j", (text, title) => expect(titleFrom(text)).toBe(title));

  it("ends a long one at a word", () => {
    const title = titleFrom(
      "How do harbour pilots decide whether a ship can cross the bar in a falling tide at night",
    );
    expect(title.length).toBeLessThanOrEqual(65);
    expect(title).toBe("How do harbour pilots decide whether a ship can cross the bar…");
  });
  it("is quick with a long line of anything", () => {
    const from = performance.now();
    titleFrom("a.".repeat(40_000));
    titleFrom(" ".repeat(80_000));
    expect(performance.now() - from).toBeLessThan(200);
  });
  it("names what it is about when only a way was chosen", () => {
    const of = [{ title: "Tides" }, { title: "Winds" }, { title: "Bars" }];
    expect(titleFrom(summarize.text, of.slice(0, 1))).toBe("Summary of Tides");
    expect(titleFrom(compare.text, of)).toBe("Comparing Tides and 2 more");
    expect(titleFrom(`Which is right?\n${compare.text}`, of)).toBe("Which is right?");
  });
});

describe("a way to begin", () => {
  it("keeps own words, and gives way to another", () => {
    const first = beginWith(summarize, "For the crossing in May.");
    expect(first).toBe(`For the crossing in May.\n${summarize.text}`);
    expect(beginWith(compare, first)).toBe(`For the crossing in May.\n${compare.text}`);
    expect(beginWith(compare, "")).toBe(compare.text);
  });
});

describe("how long ago", () => {
  const now = new Date(2026, 4, 20, 15, 0).getTime();
  const minutes = (n: number) => ago(now - n * 60_000, now);
  it("says it as a person would", () => {
    expect(minutes(0.5)).toBe("just now");
    expect(minutes(1)).toBe("1 minute ago");
    expect(minutes(125)).toBe("2 hours ago");
    expect(minutes(24 * 60)).toBe("yesterday");
    expect(minutes(-5)).toBe("just now");
  });
});
