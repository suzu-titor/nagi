import { expect, it } from "vitest";
import { parts, stepWords, workSummary } from "./steps";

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

it("counts handed over tasks, and not the waiting for them", () => {
  const steps = [
    tool("mcp__nagi__delegate", "Write tests"),
    tool("mcp__nagi__delegate", "Review"),
    tool("mcp__nagi__wait_for_helpers", "{}"),
    tool("mcp__nagi__read_helper", "e0805758-1500-41ef-98b5-e82a39441b9a"),
  ];
  expect(workSummary(steps)).toBe("Handed over 2 tasks");
  expect(workSummary(steps.slice(2, 3))).toBe("Waited for helpers");
  expect(
    workSummary([tool("mcp__nagi__take_changes", "e0805758"), tool("Bash", "node --test")]),
  ).toBe("Ran 1 command and took in the changes of 1 helper");
});

it("names a step in plain words, and a file by its place in the project", () => {
  const file =
    "C:\\Users\\me\\AppData\\nagi\\runs\\e0805758-1500-41ef-98b5-e82a39441b9a\\src\\a.ts";
  expect(stepWords(tool("Write", file))).toEqual({ verb: "Edited", detail: "src/a.ts" });
  expect(stepWords(tool("Bash", "pnpm test"), true)).toEqual({
    verb: "Running",
    detail: "pnpm test",
  });
  expect(stepWords(tool("mcp__nagi__wait_for_helpers", "{}"), true)).toEqual({
    verb: "Waiting for helpers",
    detail: "",
  });
  expect(stepWords(tool("mcp__nagi__take_changes", "e0805758")).detail).toBe("");
  expect(stepWords(tool("mcp__nagi__delegate", "Write the tests"))).toEqual({
    verb: "Handed over",
    detail: "Write the tests",
    title: true,
  });
  expect(stepWords(tool("Mystery", "{}"))).toEqual({ verb: "Mystery", detail: "" });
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
