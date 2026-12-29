import { describe, expect, it } from "vitest";
import { nameOfBuild, wishIn } from "./wish";

const uses = (text: string) => {
  const w = wishIn(text);
  return w && [w.kind, w.page && "page", w.talk && "talk"].filter(Boolean).join(" ");
};

describe("a wish to start a research", () => {
  it.each([
    ["start a research based off this convo", "research talk"],
    ["start a resaerch based off the convo or the website", "research page talk"],
    ["can you start a research on this website", "research page"],
    ["Start a research session about what we discussed", "research talk"],
    ["please open a new research project from this page", "research page"],
    ["research this", "research page talk"],
    ["research this article for me", "research page"],
    ["start a research", "research page talk"],
    ["start a deep research with all the context", "research page talk"],
    ["start a research based off both", "research page talk"],
    ["Summarize this and then start a research on it", "research page talk"],
    ["turn this into a research", "research page talk"],
    ["do a deep dive on this page", "research page"],
    ["look this up online", "research page talk"],
    ["start a research on how heat pumps work", "research"],
    ["research how heat pumps work in old houses", "research"],
    ["search the web for quiet dishwashers", "research"],
    [
      "start a research into t3 codes features, what makes it good, stuff people enjoy about it and the features everyone like about it",
      "research",
    ],
  ])("%s", (text, wanted) => expect(uses(text)).toBe(wanted));

  it("knows the topic", () => {
    expect(wishIn("start a research on how heat pumps work.")?.topic).toBe("how heat pumps work");
    expect(wishIn("start a research into kites, what makes it fly")?.topic).toBe(
      "kites, what makes it fly",
    );
    expect(wishIn("Research quiet dishwashers")?.topic).toBe("quiet dishwashers");
    expect(wishIn("start a research based off this convo")?.topic).toBe("");
    expect(wishIn("search the web for quiet dishwashers")?.topic).toBe("quiet dishwashers");
  });
});

describe("a wish to start a build", () => {
  it.each([
    ["start a build sesh based off the convo", "build talk"],
    ["start a build session from this website", "build page"],
    ["start a build", "build page talk"],
    ["can you open a new coding task with everything we discussed", "build talk"],
    ["build this", "build page talk"],
    ["build it for me", "build page talk"],
    ["send this to build", "build page talk"],
    ["build me a clock like the one on this page", "build page"],
    ["build a landing page based on this site", "build page"],
  ])("%s", (text, wanted) => expect(uses(text)).toBe(wanted));
});

describe("a build that needs nothing from here", () => {
  it.each([
    ["build me a herb checklist app", "Herb checklist app"],
    ["Please make a website for my bakery", "Website"],
    ["create a small game where a cat jumps", "Small game"],
    ["code a pomodoro timer", "Pomodoro timer"],
    ["build me a web page with a packing list for my trip", "Packing list"],
  ])("%s", (text, name) => {
    expect(uses(text)).toBe("build");
    expect(nameOfBuild(text)).toBe(name);
    expect(wishIn(text)?.topic).not.toBe("");
  });
  it("has no name when the words point somewhere", () => {
    expect(nameOfBuild("build this")).toBe("");
    expect(nameOfBuild("start a build from this page")).toBe("");
    expect(nameOfBuild("build me a clock like the one on this page")).toBe("Clock");
  });
});

describe("a research that is built from afterwards", () => {
  it.each([
    ["research which herbs grow indoors, then build a planner", "herbs grow indoors"],
    ["Research which herbs grow indoors and build me a planner app.", "herbs grow indoors"],
    ["research which herbs grow indoors and make a website about it", "herbs grow indoors"],
    ["research herbs. After that build something to track them", "herbs"],
    ["research herbs and build it", "herbs"],
  ])("%s", (text, topic) => {
    const wish = wishIn(text);
    expect(wish).toMatchObject({ kind: "research", topic });
    expect(wish?.next).toMatch(/^(?:build|make) /);
  });
  it.each([
    "research how people plan and build a house",
    "research the best way to build an app",
    "research herbs and then make a list of the hardiest",
    "research quiet dishwashers",
  ])("not: %s", (text) => expect(wishIn(text)).toMatchObject({ kind: "research", next: null }));
});

describe("anything else", () => {
  it.each([
    "what is research",
    "summarize this research paper",
    "how do I start a research project?",
    "what does the research say about tides",
    "research shows that tides are high, is that right?",
    "write a research proposal",
    "make a research plan",
    "why does the build fail",
    "how do I run a build",
    "create a build script",
    "start a build server",
    "how is this built",
    "explain what a build session is",
    "is the conversation about building a house",
    'what does "start a research" do',
    "the author wants to start a business",
    "build up my confidence",
    "make a website logo idea list",
    "how do I make an app",
    "make a list of apps for running",
    "summarize this page",
    "",
  ])("%s", (text) => expect(wishIn(text)).toBeNull());
});
