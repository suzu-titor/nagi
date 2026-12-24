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

const COUNTED: [RegExp, string, string, string][] = [
  [/^(read|notebookread)$/i, "read", "file", "files"],
  [/^(edit|multiedit|write|notebookedit)$/i, "edited", "file", "files"],
  [/^(bash|powershell|shell)$/i, "ran", "command", "commands"],
  [/^(grep|glob|ls|search)$/i, "searched", "time", "times"],
  [/delegate|helper/i, "handed over", "task", "tasks"],
];

/** "Read 4 files and ran 2 commands". Files count once, however often they were opened. */
export function workSummary(steps: Tool[]): string {
  const groups = COUNTED.map(([match, verb, one, many]) => {
    const hits = steps.filter((s) => match.test(s.name));
    const n = many === "files" ? new Set(hits.map((s) => s.detail)).size : hits.length;
    return n ? `${verb} ${n} ${n === 1 ? one : many}` : "";
  }).filter(Boolean);
  const other = steps.filter((s) => !COUNTED.some(([match]) => match.test(s.name))).length;
  if (other) groups.push(`took ${other} other ${other === 1 ? "step" : "steps"}`);
  const last = groups.pop() ?? "";
  const text = groups.length ? `${groups.join(", ")} and ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
