import { describe, expect, it } from "vitest";
import type { AgentProvider } from "../../lib/contracts";
import { isHard, pairOf } from "./auto";

const all = ["low", "medium", "high"];
const provider = (id: AgentProvider["id"], names: string[], efforts = all) =>
  ({
    id,
    efforts,
    models: names.map((name) => ({ id: name.toLowerCase().replaceAll(" ", "-"), name, efforts })),
  }) as unknown as AgentProvider;

describe("who answers by itself in Browse", () => {
  it("has a quick one and a smarter one of each company's own list", () => {
    const claude = provider("claude", ["Opus 5.6", "Sonnet 5.6", "Haiku 5.5", "Haiku 4.5"]);
    expect(pairOf(claude)).toEqual({
      quick: { model: "haiku-5.5", effort: "low" },
      smart: { model: "sonnet-5.6", effort: "medium" },
    });
    const chatgpt = provider("codex", [
      ...["GPT-6.3-Astra", "GPT-6.2-Astra", "GPT-6.2-Sol", "GPT-6-Luna", "GPT-5.6-Luna"],
    ]);
    expect(pairOf(chatgpt)).toEqual({
      quick: { model: "gpt-6-luna", effort: "low" },
      smart: { model: "gpt-6.3-astra", effort: "medium" },
    });
  });

  it("tells the only one to be brief, and takes the provider's own where no list is known", () => {
    const grok = pairOf(provider("grok", ["Grok 4.7"]));
    expect([grok.quick.model, grok.smart.model]).toEqual(["grok-4.7", "grok-4.7"]);
    expect([grok.quick.effort, grok.smart.effort]).toEqual(["low", "medium"]);
    expect(pairOf(provider("kimi", [], []))).toEqual({
      quick: { model: null, effort: null },
      smart: { model: null, effort: null },
    });
  });

  it("knows a quick question from a harder one", () => {
    const quick = { text: "what do i get with github pro", asked: 0, sources: 1, size: 9_000 };
    expect(isHard(quick)).toBe(false);
    expect(isHard({ ...quick, text: "what is a planet" })).toBe(false);
    expect(isHard({ ...quick, asked: 3 })).toBe(true);
    expect(isHard({ ...quick, sources: 3 })).toBe(true);
    expect(isHard({ ...quick, size: 200_000 })).toBe(true);
    expect(isHard({ ...quick, text: "Compare the two plans" })).toBe(true);
    expect(isHard({ ...quick, text: "word ".repeat(120) })).toBe(true);
  });
});
