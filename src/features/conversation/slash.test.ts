import { describe, expect, it, vi } from "vitest";
import { offerFor, type SlashCommand, typedCommand, without } from "./slash";

const at = (text: string) => typedCommand(text, text.length);

describe("reading a command", () => {
  it("sees one at the start and after a space, but not inside a path or an address", () => {
    expect(at("/mo")).toEqual({ start: 0, name: "mo", rest: null });
    expect(at("first line\n/new")).toEqual({ start: 11, name: "new", rest: null });
    expect(at("/model son")).toEqual({ start: 0, name: "model", rest: "son" });
    for (const text of ["src/app", "https://a", "/usr/bin", "1/2", "plain words"]) {
      expect(at(text)).toBeNull();
    }
  });

  it("reads only up to the caret, and takes only the command away", () => {
    const text = "/ask what is a tide?";
    const typed = typedCommand(text, 4);
    expect(typed?.name).toBe("ask");
    expect(without(text, typed as NonNullable<typeof typed>, 4)).toEqual({
      text: "what is a tide?",
      at: 0,
    });
  });
});

describe("what is offered", () => {
  const run = vi.fn();
  const commands: SlashCommand[] = [
    { name: "new", note: "Start a new conversation", run },
    {
      name: "effort",
      note: "Choose how long it thinks",
      choices: () => ["low", "high"].map((word) => ({ word, label: word, run })),
    },
  ];
  const offer = (text: string) => offerFor(at(text), commands, () => {});

  it("narrows down while typing and offers nothing that does not exist", () => {
    expect(offer("/")?.items.map((i) => i.label)).toEqual(["/new", "/effort"]);
    expect(offer("/ef")?.items.map((i) => i.label)).toEqual(["/effort"]);
    expect(offer("/publish")).toBeNull();
  });

  it("goes on with the choices of a command that has some", () => {
    expect(offer("/effort ")?.items.map((i) => i.label)).toEqual(["low", "high"]);
    expect(offer("/effort hi")?.items.map((i) => i.label)).toEqual(["high"]);
    // The rest of a message is not a choice.
    expect(offer("/new thoughts")).toBeNull();
  });
});
