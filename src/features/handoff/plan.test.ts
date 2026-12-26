import { describe, expect, it } from "vitest";
import { addressesIn, choosePages, readPlan } from "./plan";

const found = (...urls: string[]) => urls.map((url) => ({ url, title: `About ${url}` }));

describe("a plan", () => {
  it("has a title, what it is about and the searches, however they are marked", () => {
    const plan = readPlan(`**Why tide tables are wrong**

Cover: Teal, wave

I'll look at storms.

- Search: how tide tables are made
2. **Search:** "storm surge height"
search: How tide tables are made`);
    expect(plan.title).toBe("Why tide tables are wrong");
    expect(plan.said).toBe("I'll look at storms.");
    expect(plan.look).toEqual({ color: "teal", symbol: "wave" });
    expect(plan.searches).toEqual(["how tide tables are made", "storm surge height"]);
  });

  it("can be a question back, with nothing to search for", () => {
    const plan = readPlan("Which harbour do you mean?");
    expect(plan).toMatchObject({ title: null, said: "Which harbour do you mean?", searches: [] });
    expect(plan.look).toEqual({ color: null, symbol: null });
  });
});

describe("the pages to read", () => {
  it("are the first of every search, each once and at most two from one site", () => {
    const pages = choosePages(
      [
        found("https://a.example/1", "https://a.example/2", "https://a.example/3"),
        found("https://www.a.example/1/", "https://b.example/", "https://c.example/#top"),
      ],
      ["http://c.example"],
      10,
    );
    expect(pages.map((p) => p.url)).toEqual([
      "https://a.example/1",
      "https://a.example/2",
      "https://b.example/",
    ]);
    expect(pages.every((p) => p.state === "waiting")).toBe(true);
    expect(choosePages([found("https://a.example/1", "https://b.example/")], [], 1)).toHaveLength(
      1,
    );
  });

  it("come with the addresses the person wrote", () => {
    expect(addressesIn("look at https://a.example/x, and (https://b.example/y).")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
    ]);
  });
});
