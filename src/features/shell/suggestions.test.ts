import { describe, expect, it } from "vitest";
import { matchScore, rankSuggestions, SUGGESTION_LIMIT } from "./suggestions";

const sources = {
  tabs: [
    { id: "t1", url: "https://ocean.example.org/tides", title: "Tide charts" },
    { id: "t2", url: "https://data.example.net/stations", title: "Station data" },
  ],
  bookmarks: [
    { url: "https://ocean.example.org/tides", title: "Tide charts bookmark" },
    { url: "https://contrast.example.com/", title: "Colour contrast checker" },
  ],
  pinned: [{ url: "https://board.example.com/", title: "Issue board" }],
  shortcuts: [{ url: "https://weather.example.org/", title: "Weather" }],
  notes: [{ url: "https://ocean.example.org/guide", title: "Harbour guide" }],
};

describe("matchScore", () => {
  it("ranks a host prefix above a word prefix above a substring", () => {
    expect(matchScore("oce", "https://ocean.example.org/tides", "Tide charts")).toBe(0);
    expect(matchScore("tide", "https://ocean.example.org/tides", "Tide charts")).toBe(1);
    expect(matchScore("hart", "https://ocean.example.org/tides", "Tide charts")).toBe(2);
    expect(matchScore("zzz", "https://ocean.example.org/tides", "Tide charts")).toBeNull();
    // The scheme is in every address, so it is not a match by itself.
    expect(matchScore("h", "https://ocean.example.org/", "Tide")).toBeNull();
    expect(matchScore("https://oce", "https://ocean.example.org/", "Tide")).toBe(2);
  });
});

describe("rankSuggestions", () => {
  it("returns nothing until someone has typed", () => {
    expect(rankSuggestions("", sources)).toEqual([]);
    expect(rankSuggestions("   ", sources)).toEqual([]);
  });

  it("puts host prefixes first and keeps at most six unique addresses", () => {
    const many = {
      bookmarks: Array.from({ length: 8 }, (_, i) => ({
        url: `https://ex${i}.example.com/`,
        title: `Site ${i}`,
      })),
    };
    const found = rankSuggestions("ex", many);
    expect(found).toHaveLength(SUGGESTION_LIMIT);
    expect(found.every((item) => item.url.includes("example.com"))).toBe(true);
  });

  it("drops duplicate addresses and prefers the open tab", () => {
    const found = rankSuggestions("ocean", sources);
    const tides = found.filter((item) => item.url.includes("/tides"));
    expect(tides).toHaveLength(1);
    expect(tides[0]?.kind).toBe("tab");
    expect(tides[0]?.tabId).toBe("t1");
  });

  it("orders host prefix, then word prefix, then substring", () => {
    const found = rankSuggestions("ex", {
      bookmarks: [
        { url: "https://other.test/page", title: "See the context notes" },
        { url: "https://news.test/daily", title: "Example weekly" },
        { url: "https://example.com/", title: "Home" },
      ],
    });
    expect(found.map((item) => item.url)).toEqual([
      "https://example.com/",
      "https://news.test/daily",
      "https://other.test/page",
    ]);
  });

  it("skips the new tab page", () => {
    expect(
      rankSuggestions("nagi", {
        tabs: [{ id: "n", url: "nagi:newtab", title: "New tab" }],
      }),
    ).toEqual([]);
  });
});
