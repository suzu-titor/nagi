import { describe, expect, it } from "vitest";
import { isBare, mentionLine } from "./mention-line";

const link = "[Tide tables](nagi:note/tides)";
const names = (id: string) => ({ tides: "Tide tables, new", other: "Other page" })[id];
const read = (passage: string, text = link, linked = true) => {
  const { before, match, after } = mentionLine({ passage, text, linked }, names);
  return `${before}|${match}|${after}`;
};

describe("the line around a link", () => {
  it("has no marks of Markdown, and the page's name as it is now", () => {
    expect(read(`- [ ] See **${link}** and \`code\`.[^abc123]`)).toBe(
      "See |Tide tables, new| and code.",
    );
    expect(read(`> [!tip]- From ${link} ~~not~~ [here](https://a.example)`)).toBe(
      "From |Tide tables, new| not here",
    );
    expect(read(`> - [x] *Soon* ${link}, snake_case_name stays`)).toBe(
      "Soon |Tide tables, new|, snake_case_name stays",
    );
    expect(read(`| ${link} | [Other](nagi:note/other) |`)).toBe("|Tide tables, new|  Other page");
    expect(read(`## About ${link}`)).toBe("About |Tide tables, new|");
  });

  it("keeps the words that were chosen for a link", () => {
    const own = '[later](nagi:note/tides "own")';
    expect(read(`It comes ${own} every day`, own)).toBe("It comes |later| every day");
    expect(read(`${link} and ${own}`)).toBe("|Tide tables, new| and later");
  });

  it("stays whole when it was cut", () => {
    expect(read(`…and ${link} with [a long li…`)).toBe("…and |Tide tables, new| with a long li…");
    expect(read(`and ${link} with [a link](https://exam…`)).toBe(
      "and |Tide tables, new| with a link…",
    );
    // The link itself did not fit.
    expect(read("See [Tide tab…")).toBe("See Tide tab…||");
  });

  it("shows words without a link as they are written", () => {
    expect(read("The TIDE tables are **old**.", "TIDE tables", false)).toBe(
      "The |TIDE tables| are old.",
    );
  });

  it("knows when it says nothing more than the name", () => {
    const line = (passage: string) => mentionLine({ passage, text: link, linked: true }, names);
    expect(isBare(line(`- ${link}.`))).toBe(true);
    expect(isBare(line(`- ${link} twice`))).toBe(false);
  });
});
