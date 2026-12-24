import { createStore, produce, reconcile } from "solid-js/store";
import type { AgentEvent, AgentItem, AgentRun, AgentRunState } from "../../lib/contracts";

export interface AgentView {
  runs: AgentRun[];
}

export const [agent, setAgent] = createStore<AgentView>({ runs: [] });

export const isActive = (state: AgentRunState) => state === "running" || state === "waiting";

function append(items: AgentItem[], item: AgentItem): void {
  const last = items.at(-1);
  if (item.kind === "text" && last?.kind === "text") last.text += item.text;
  else items.push(item);
}

/** Events for runs that are not on screen are ignored. */
export function applyAgentEvent(view: AgentView, e: AgentEvent): void {
  const run = view.runs.find((r) => r.id === e.runId);
  if (!run) return;
  if ("seq" in e) {
    // The run was loaded with this item already in it.
    if (e.seq <= run.seq) return;
    run.seq = e.seq;
  }
  switch (e.kind) {
    case "text":
      append(run.transcript, { kind: "text", text: e.text });
      break;
    case "tool":
      append(run.transcript, { kind: "tool", name: e.name, detail: e.detail });
      break;
    case "approval":
      // A reload may already have brought this one from the core.
      if (!run.questions.some((q) => q.requestId === e.requestId)) {
        run.questions.push({ requestId: e.requestId, name: e.name, detail: e.detail });
      }
      break;
    case "state":
      run.state = e.state;
      run.message = e.message;
      if (e.review) run.review = e.review;
      if (!isActive(e.state)) run.questions = [];
      break;
  }
}

/** Events that arrived before the run they belong to was loaded. */
let early: AgentEvent[] = [];
const MAX_EARLY = 500;

export function receive(e: AgentEvent): void {
  if (!agent.runs.some((r) => r.id === e.runId)) {
    early = [...early.slice(1 - MAX_EARLY), e];
    return;
  }
  setAgent(produce((view) => applyAgentEvent(view, e)));
}

/** Replaces the list with runs from the core, then adds what arrived meanwhile. */
export function showRuns(runs: AgentRun[]): void {
  setAgent("runs", reconcile(runs, { key: "id" }));
  const waiting = early;
  early = [];
  if (runs.length > 0) waiting.forEach(receive);
}

export function answered(runId: string, requestId: string): void {
  setAgent(
    "runs",
    (r) => r.id === runId,
    "questions",
    (all) => all.filter((q) => q.requestId !== requestId),
  );
}
