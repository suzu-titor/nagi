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
  review: "open",
  startedAt: 1,
});

describe("applyAgentEvent", () => {
  it("joins streamed text and keeps tool calls in order", () => {
    const view: AgentView = { runs: [run()], questions: {} };
    const base = { runId: "r", at: 1 };
    applyAgentEvent(view, { ...base, kind: "text", text: "Hel" });
    applyAgentEvent(view, { ...base, kind: "text", text: "lo" });
    applyAgentEvent(view, { ...base, kind: "tool", name: "Edit", detail: "a.ts" });
    applyAgentEvent(view, { ...base, kind: "text", text: "Done" });
    expect(view.runs[0]?.transcript).toEqual([
      { kind: "text", text: "Hello" },
      { kind: "tool", name: "Edit", detail: "a.ts" },
      { kind: "text", text: "Done" },
    ]);
  });

  it("clears open questions when a run ends", () => {
    const view: AgentView = { runs: [run()], questions: {} };
    const base = { runId: "r", at: 1 };
    applyAgentEvent(view, { ...base, kind: "approval", requestId: "q", name: "Bash", detail: "x" });
    expect(view.questions.r).toHaveLength(1);
    applyAgentEvent(view, { ...base, kind: "state", state: "cancelled", message: null });
    expect(view.questions.r).toBeUndefined();
    expect(view.runs[0]?.state).toBe("cancelled");
  });

  it("ignores runs from another project", () => {
    const view: AgentView = { runs: [run()], questions: {} };
    applyAgentEvent(view, { runId: "other", at: 1, kind: "text", text: "secret" });
    expect(view.runs[0]?.transcript).toEqual([]);
  });
});
