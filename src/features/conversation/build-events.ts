/** What a build tells beyond text: steps, tasks, plans, questions and tokens, put into its run. */
import type { BuildEvent, BuildItem, BuildRun } from "../../lib/commands/build";
import type { AgentItem, AgentRun } from "../../lib/contracts";

/** For a run that was made before there was more to say about it. */
const bare = (): BuildRun => ({
  place: { kind: "copy" },
  checkpoint: false,
  choices: null,
  tokens: null,
  changed: null,
});

const same = (old: AgentItem, item: BuildItem): boolean =>
  item.kind === "step" ? old.kind === "step" && old.id === item.id : old.kind === item.kind;

/** A step goes on where it is. There is one list of tasks and one plan, the newest. */
function put(items: AgentItem[], item: BuildItem): void {
  const known = item.kind === "compacted" ? undefined : items.findLast((old) => same(old, item));
  if (known) Object.assign(known, item);
  else items.push(item);
}

export function applyBuild(run: AgentRun, e: BuildEvent): void {
  if (e.kind === "item") {
    put(run.transcript, e.item);
    return;
  }
  run.build ??= bare();
  if (e.kind === "choices") run.build.choices = e.asked;
  else if (e.kind === "tokens") run.build.tokens = e.tokens;
  else if (run.build.choices?.requestId === e.requestId) run.build.choices = null;
}

/** Nothing goes on after the end, whatever was still open then. */
export function endBuild(run: AgentRun, at: number): void {
  if (run.build) run.build.choices = null;
  for (const item of run.transcript) {
    if (item.kind !== "step" || item.state !== "running") continue;
    item.state = run.state === "done" ? "done" : "failed";
    item.endedAt ??= at;
  }
}
