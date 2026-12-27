import { describe, expect, it } from "vitest";
import { run } from "./fixtures";
import { afterEdit, namedIn, namingAt, pathItem, pieces, talkItem } from "./mentions";
import { step } from "./recall";

const tide = pathItem("src/tide.ts");
const tides = pathItem("src/tides.ts");
const src = pathItem("src/");
const names = (text: string) =>
  namedIn(text, [tide, tides, src]).map((s) => text.slice(s.from, s.to));

describe("what is being named", () => {
  it("starts at an @ of its own", () => {
    expect(namingAt("Look at @src/ti", 15)).toEqual({ start: 8, query: "src/ti" });
    expect(namingAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(namingAt("(@a", 3)).toEqual({ start: 1, query: "a" });
  });
  it("is nothing in an address, or after the word ended", () => {
    expect(namingAt("me@example", 10)).toBeNull();
    expect(namingAt("@src and", 8)).toBeNull();
  });
});

describe("names in the text", () => {
  it("are whole words, the longest first", () => {
    expect(names("@src/tide.ts, @src/tides.ts and @src.")).toEqual([
      "@src/tide.ts",
      "@src/tides.ts",
      "@src",
    ]);
    expect(names("@src/tide.tsx")).toEqual([]);
  });
  it("cut the text into pieces that make it up again", () => {
    const text = "See @src/tide.ts now";
    expect(pieces(text, [tide])).toEqual([
      { text: "See ", named: false },
      { text: "@src/tide.ts", named: true },
      { text: " now", named: false },
    ]);
  });
  it("take along what they name when they go, and nothing else", () => {
    expect(afterEdit("See @src/tide.ts", "See @src/tide.t", [tide, tides])).toEqual([tides]);
    expect(afterEdit("See @src/tide.ts", "@src/tide.ts first", [tide])).toEqual([tide]);
  });
});

it("knows a folder by its slash", () => {
  expect(src).toMatchObject({ path: "src", title: "src", folder: true });
  expect(tide).toMatchObject({ title: "tide.ts", folder: false });
});

it("takes the end of a long conversation along, without what is still being said", () => {
  const long = run("a", { text: "x".repeat(30_000) });
  const last = run("b", { text: "And now?" });
  const item = talkItem({ id: "t", title: "Old  talk" }, [
    long,
    last,
    run("c", { state: "running" }),
  ]);
  expect(item).toMatchObject({ kind: "note", id: "thread:t", title: "Old talk" });
  const { content } = item as { content: string };
  expect(content.length).toBeLessThan(24_100);
  expect(content).toContain("And now?");
  expect(content).not.toContain("Question c");
});

describe("earlier messages", () => {
  const said = ["one", "two", "two", "three"];
  it("come back one after the other, and the box is empty again after the newest", () => {
    let now = step(said, null, "", "back");
    expect(now?.text).toBe("three");
    now = step(said, now, "three", "back");
    now = step(said, now, "two", "back");
    expect(now?.text).toBe("one");
    expect(step(said, now, "one", "back")).toBeNull();
    now = step(said, now, "one", "forward");
    now = step(said, now, "two", "forward");
    now = step(said, now, "three", "forward");
    expect(now?.text).toBe("");
  });
  it("leave the arrows alone once something is written", () => {
    expect(step(said, null, "words", "back")).toBeNull();
    expect(step(said, { at: 2, text: "three" }, "three!", "back")).toBeNull();
    expect(step(said, null, "", "forward")).toBeNull();
  });
});
