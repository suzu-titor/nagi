import { describe, expect, it } from "vitest";
import type { AgentRun } from "../../lib/contracts";
import { type AgentView, applyAgentEvent } from "./agent-state";

const run = (): AgentRun => ({
  id: "r",
  workspaceId: "w",
  provider: "claude",
  prompt: "p",
  state: "running",
  message: null,
  transcript: [],
  questions: [],
  seq: 0,
  review: "open",
  startedAt: 1,
});

describe("applyAgentEvent", () => {
  it("joins streamed text and keeps tool calls in order", () => {
    const view: AgentView = { runs: [run()] };
    const base = { runId: "r", at: 1 };
    applyAgentEvent(view, { ...base, kind: "text", seq: 1, text: "Hel" });
    applyAgentEvent(view, { ...base, kind: "text", seq: 2, text: "lo" });
    applyAgentEvent(view, { ...base, kind: "tool", seq: 3, name: "Edit", detail: "a.ts" });
    applyAgentEvent(view, { ...base, kind: "text", seq: 4, text: "Done" });
    expect(view.runs[0]?.transcript).toEqual([
      { kind: "text", text: "Hello" },
      { kind: "tool", name: "Edit", detail: "a.ts" },
      { kind: "text", text: "Done" },
    ]);
  });

  it("skips items the loaded run already includes", () => {
    const loaded: AgentRun = { ...run(), transcript: [{ kind: "text", text: "Hello" }], seq: 2 };
    const view: AgentView = { runs: [loaded] };
    for (const [seq, text] of [
      [1, "Hel"],
      [2, "lo"],
      [3, " again"],
    ] as const) {
      applyAgentEvent(view, { runId: "r", at: 1, kind: "text", seq, text });
    }
    expect(view.runs[0]?.transcript).toEqual([{ kind: "text", text: "Hello again" }]);
  });

  it("clears open questions when a run ends", () => {
    const view: AgentView = { runs: [run()] };
    const base = { runId: "r", at: 1 };
    applyAgentEvent(view, { ...base, kind: "approval", requestId: "q", name: "Bash", detail: "x" });
    expect(view.runs[0]?.questions).toHaveLength(1);
    applyAgentEvent(view, { ...base, kind: "state", state: "cancelled", message: null });
    expect(view.runs[0]?.questions).toEqual([]);
    expect(view.runs[0]?.state).toBe("cancelled");
  });

  it("ignores runs from another project", () => {
    const view: AgentView = { runs: [run()] };
    applyAgentEvent(view, { runId: "other", at: 1, kind: "text", seq: 1, text: "secret" });
    expect(view.runs[0]?.transcript).toEqual([]);
  });
});
