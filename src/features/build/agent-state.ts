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

/** Events for runs that are not on screen are ignored; the saved copy is
 * loaded when their project is opened. */
export function applyAgentEvent(view: AgentView, e: AgentEvent): void {
  const run = view.runs.find((r) => r.id === e.runId);
  if (!run) return;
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
      if (!isActive(e.state)) run.questions = [];
      break;
  }
}

export const receive = (e: AgentEvent) => setAgent(produce((view) => applyAgentEvent(view, e)));

/** Replaces the list with saved runs. */
export function showRuns(runs: AgentRun[]): void {
  setAgent("runs", reconcile(runs, { key: "id" }));
}

export function answered(runId: string, requestId: string): void {
  setAgent(
    "runs",
    (r) => r.id === runId,
    "questions",
    (all) => all.filter((q) => q.requestId !== requestId),
  );
}
