import { describe, expect, it } from "vitest";
import { briefFrom, citations, toNote } from "./citations";
import { note, page, run } from "./fixtures";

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

describe("a reply about a note", () => {
  const source = {
    ...{ id: "abc123", url: "https://s1.example.com/", title: "Study" },
    ...{ capturedAt: 7, excerpt: "It dries." },
  };
  const kept = [{ ...note("n1", "Dries.[^abc123]"), sources: [source] }];

  it("shows the note's own sources as citations", () => {
    const { found, missing } = citations("So it dries.[^abc123] And [^zzz999].", kept);
    expect(found).toMatchObject([{ number: 1, title: "Study", text: "It dries.", tabId: null }]);
    expect(missing).toEqual(["zzz999"]);
  });

  it("keeps them, with the same ids, when it is saved", () => {
    const { body, sources } = toNote("It dries.[^abc123] Not this.[^zzz999]", kept);
    expect(body).toBe("It dries.[^abc123] Not this.");
    expect(sources).toEqual([source]);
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

describe("a reply taken to Build", () => {
  const answer = run("r1", {
    text: "Summarize this page",
    context: [page("S1", ["It dries."])],
    transcript: [{ kind: "text", text: "It dries [S1.p1], maybe [S1.p9]." }],
  });

  it("keeps its words and the passages behind them, without made-up ids", () => {
    const brief = briefFrom(answer);
    expect(brief).toMatchObject({ kind: "note", id: "r1", title: "Summarize this page" });
    if (brief.kind !== "note") throw new Error("A brief is a note.");
    expect(brief.sources).toMatchObject([{ excerpt: "It dries." }]);
    expect(brief.content).toBe(`It dries[^${brief.sources[0]?.id}], maybe.`);
  });

  it("is named after its own heading, if it has one", () => {
    const named = (text: string) =>
      briefFrom({ ...answer, transcript: [{ kind: "text", text }] }).title;
    expect(named("Here it is.\n\n## Show **safe** heights\n\n- One.")).toBe("Show safe heights");
    expect(named("# Add `crossing.js`\n\nOne file.")).toBe("Add crossing.js");
    expect(named("```sh\n# A comment\n```\nDone.")).toBe("Summarize this page");
  });

  it("looks an id up only in what its own message sent", () => {
    const other = run("r2", { ...answer, id: "r2", context: [page("S1", ["It floods."])] });
    const passage = (r: typeof answer) => citations("[S1.p1]", r.context).found[0]?.text;
    expect(passage(answer)).toBe("It dries.");
    expect(passage(other)).toBe("It floods.");
  });
});
