import { describe, expect, it } from "vitest";
import { completion, matchScore, rankSuggestions, SUGGESTION_LIMIT } from "./suggestions";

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

describe("completion", () => {
  const items = rankSuggestions("e", {
    history: [
      { url: "https://www.example.com/Guide/one", title: "Guide" },
      { url: "http://example.net:8080/", title: "Local" },
    ],
  });
  it("adds the rest of the site, then of the page once its path is begun", () => {
    expect(completion("ex", items)).toEqual({ rest: "ample.com", url: "https://www.example.com" });
    expect(completion("https://ex", items)?.rest).toBe("ample.com");
    expect(completion("example.com/G", items)).toEqual({
      rest: "uide/one",
      url: "https://www.example.com/Guide/one",
    });
    expect(completion("example.n", items)).toEqual({
      rest: "et:8080",
      url: "http://example.net:8080",
    });
  });
  it("takes a known address as it stands and never guesses what a page was asked for", () => {
    const known = rankSuggestions("shop.example", {
      history: [
        { url: "https://shop.example/cart?item=7", title: "Cart" },
        { url: "https://shop.example/orders/12", title: "Order" },
        { url: "https://shop.example/orders", title: "Orders" },
      ],
    });
    expect(completion("shop.example/cart", known)).toBeNull();
    expect(completion("shop.example/car", known)).toBeNull();
    expect(completion("shop.example/cart?i", known)?.rest).toBe("tem=7");
    expect(completion("shop.example/orders", known)).toBeNull();
  });
  it("adds nothing to words, to a whole address or to one it does not know", () => {
    for (const typed of ["", "ex ample", "example.com", "guide", "https://"])
      expect(completion(typed, items)).toBeNull();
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
