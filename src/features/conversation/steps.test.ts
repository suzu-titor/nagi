import { expect, it } from "vitest";
import { parts, workSummary } from "./steps";

const tool = (name: string, detail: string) => ({ kind: "tool" as const, name, detail });

it("tells what was done in one sentence", () => {
  const steps = [
    tool("Read", "a.ts"),
    tool("Read", "a.ts"),
    tool("Read", "b.ts"),
    tool("Bash", "pnpm test"),
    tool("Bash", "pnpm test"),
  ];
  expect(workSummary(steps)).toBe("Read 2 files and ran 2 commands");
  expect(workSummary([tool("Edit", "a.ts")])).toBe("Edited 1 file");
  expect(workSummary([tool("Mystery", "")])).toBe("Took 1 other step");
});

it("joins steps between two pieces of text", () => {
  const shown = parts([
    { kind: "text", text: "First" },
    tool("Read", "a.ts"),
    tool("Edit", "a.ts"),
    { kind: "text", text: "  " },
    { kind: "text", text: "Done" },
  ]);
  expect(shown.map((p) => p.kind)).toEqual(["text", "work", "text"]);
});
