import type { AgentItem } from "../../lib/contracts";

export type Tool = Extract<AgentItem, { kind: "tool" }>;
type Part = { kind: "text"; text: string } | { kind: "work"; steps: Tool[] };

/** Steps between two pieces of text belong together. */
export function parts(items: AgentItem[]): Part[] {
  const out: Part[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind === "text") {
      if (item.text.trim()) out.push({ kind: "text", text: item.text });
    } else if (last?.kind === "work") last.steps.push(item);
    else out.push({ kind: "work", steps: [item] });
  }
  return out;
}

const COMMAND = /^(bash|powershell|shell)$/i;
const LOOK = /^(read|notebookread)$/i;
const CHANGE = /^(edit|multiedit|write|notebookedit)$/i;
const SEARCH = /^(grep|glob|ls|search)$/i;

/** While it happens, once it has, and whether the detail means something to a person. */
const WORDS: [RegExp, string, string, boolean][] = [
  [COMMAND, "Running", "Ran", true],
  [LOOK, "Reading", "Read", true],
  [CHANGE, "Editing", "Edited", true],
  [SEARCH, "Searching for", "Searched for", true],
  [/__delegate$/, "Handing over", "Handed over", true],
  [/__wait_for_helpers$/, "Waiting for helpers", "Waited for helpers", false],
  [/__read_helper$/, "Reading a helper's work", "Read a helper's work", false],
  [/__take_changes$/, "Taking in a helper's changes", "Took in a helper's changes", false],
];

/** Files are named from the project's folder, not from the copy's. */
const inCopy = (path: string) =>
  path.replace(/^.*[\\/]runs[\\/][0-9a-f-]{36}[\\/]/i, "").replaceAll("\\", "/");

/** What a step does, without the names agents have for their tools. */
export function stepWords(step: Tool, live = false): { verb: string; detail: string } {
  const known = WORDS.find(([match]) => match.test(step.name));
  if (!known) return { verb: step.name, detail: step.detail === "{}" ? "" : step.detail };
  const [, now, then, telling] = known;
  const file = LOOK.test(step.name) || CHANGE.test(step.name);
  const detail = file ? inCopy(step.detail) : step.detail;
  return { verb: live ? now : then, detail: telling ? detail : "" };
}

const COUNTED: [RegExp, string, string, string][] = [
  [LOOK, "read", "file", "files"],
  [CHANGE, "edited", "file", "files"],
  [COMMAND, "ran", "command", "commands"],
  [SEARCH, "searched", "time", "times"],
  [/__delegate$/, "handed over", "task", "tasks"],
  [/__take_changes$/, "took in the changes of", "helper", "helpers"],
];
/** Said only when nothing else happened. */
const QUIET = /__(wait_for_helpers|read_helper)$/;

/** "Read 4 files and ran 2 commands". Files count once, however often they were opened. */
export function workSummary(steps: Tool[]): string {
  const groups = COUNTED.map(([match, verb, one, many]) => {
    const hits = steps.filter((s) => match.test(s.name));
    const once = many === "files" || many === "helpers";
    const n = once ? new Set(hits.map((s) => s.detail)).size : hits.length;
    return n ? `${verb} ${n} ${n === 1 ? one : many}` : "";
  }).filter(Boolean);
  const other = steps.filter(
    (s) => !QUIET.test(s.name) && !COUNTED.some(([match]) => match.test(s.name)),
  ).length;
  if (other) groups.push(`took ${other} other ${other === 1 ? "step" : "steps"}`);
  const quiet = steps.at(-1);
  if (groups.length === 0 && quiet) return stepWords(quiet).verb;
  const last = groups.pop() ?? "";
  const text = groups.length ? `${groups.join(", ")} and ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
