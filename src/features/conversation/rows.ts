/**
 * What a build did, as the rows it is read in. A row holds only places in the transcript, so
 * that a step which goes on changes its own line and nothing else is drawn again.
 */
import type { BuildStep } from "../../lib/commands/build";
import type { AgentItem } from "../../lib/contracts";
import { withoutCover } from "./cover-line";
import { PAGE, stepWords } from "./steps";

export type Row = {
  kind: "text" | "step" | "group" | "tasks" | "plan" | "compacted";
  /** Places in the transcript. Only a group has several. */
  at: number[];
};
export interface Rows {
  /** What happened on the way. It folds once there is an answer. */
  work: Row[];
  /** The text at the end, and a plan that waits for the person. */
  answer: Row[];
  /** What a provider's own helper did, under the step that started it. */
  under: ReadonlyMap<string, number[]>;
}

/** Older builds only have the name of a tool and a word about it. */
const WHAT: [RegExp, BuildStep["what"]][] = [
  [/^(bash|powershell|shell)$/i, "command"],
  [/^(read|notebookread)$/i, "read"],
  [/^(grep|glob|ls|search)$/i, "search"],
  [/^(edit|multiedit|write|notebookedit)$/i, "edit"],
  [/^web|browser_[a-z]+$/i, "web"],
  [/^(task|agent)$|__delegate$/i, "agent"],
];
export type Step = Extract<AgentItem, { kind: "step" | "tool" }>;
export const isStep = (item: AgentItem | undefined): item is Step =>
  item?.kind === "step" || item?.kind === "tool";
export const whatOf = (step: Step): BuildStep["what"] =>
  step.kind === "step" ? step.what : (WHAT.find(([m]) => m.test(step.name))?.[1] ?? "tool");

/** Thinking, helpers, and steps that are still running or failed keep a line of their own. */
const joins = (step: Step) =>
  !["thinking", "agent"].includes(whatOf(step)) && !(step.kind === "step" && step.state !== "done");

export function rowsOf(items: AgentItem[], ended: boolean): Rows {
  const known = new Set(
    items.flatMap((i) => (i.kind === "step" && i.what === "agent" ? i.id : [])),
  );
  const under = new Map<string, number[]>();
  const rows: Row[] = [];
  for (const [n, item] of items.entries()) {
    if (item.kind === "text") {
      if (withoutCover(item.text).trim()) rows.push({ kind: "text", at: [n] });
    } else if (!isStep(item)) rows.push({ kind: item.kind, at: [n] });
    else if (item.kind === "step" && item.parent && known.has(item.parent)) {
      under.set(item.parent, [...(under.get(item.parent) ?? []), n]);
    } else {
      const last = rows.at(-1);
      const before = last && items[last.at[0] ?? -1];
      if (last && isStep(before) && joins(before) && joins(item)) {
        last.kind = "group";
        last.at.push(n);
      } else rows.push({ kind: "step", at: [n] });
    }
  }
  // A plan is for the person, so it stands with the answer wherever it was made.
  const plans = ended ? rows.filter((r) => r.kind === "plan") : [];
  const work = rows.filter((r) => !plans.includes(r));
  let end = work.length;
  while (end > 0 && work[end - 1]?.kind === "text") end -= 1;
  // Text that was never interrupted is all answer. Otherwise only its last piece is.
  return { work: work.slice(0, end), answer: [...work.slice(end), ...plans], under };
}

const equal = (a: Row[], b: Row[]) =>
  a.length === b.length &&
  a.every((row, n) => {
    const other = b[n] as Row;
    return (
      row.kind === other.kind &&
      row.at.length === other.at.length &&
      row.at[0] === other.at[0] &&
      row.at.at(-1) === other.at.at(-1)
    );
  });
/** Whether nothing has to be drawn differently. */
export const sameRows = (a: Rows, b: Rows): boolean =>
  equal(a.work, b.work) &&
  equal(a.answer, b.answer) &&
  a.under.size === b.under.size &&
  [...a.under].every(([id, at]) => at.length === b.under.get(id)?.length);

/** "5s", "1m 4s", "1h 5m". */
export function lasted(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Local clock time such as "3:08 PM" for the end of a turn. */
export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What each kind of step is called in `steps.ts`. */
const NAMED: Partial<Record<BuildStep["what"], string>> = {
  command: "Bash",
  read: "Read",
  search: "Search",
  edit: "Edit",
};
/** "mcp__github__create_issue" as "github: create issue". */
const plain = (name: string) =>
  name.replace(
    /^mcp__(.+?)__(.+)$/,
    (_, server, tool) => `${server}: ${tool.replaceAll("_", " ")}`,
  );

/** One step as one line. */
export function stepLine(step: Step, live = false): { verb: string; detail: string } {
  const what = whatOf(step);
  if (what === "thinking") {
    const thought = step.kind === "step" ? step.detail || step.output || "" : "";
    return live || !thought
      ? { verb: "Thinking", detail: thought ? oneLine(thought) : "" }
      : { verb: "", detail: oneLine(thought) };
  }
  if (what === "web" && !PAGE.test(step.name))
    return { verb: live ? "Looking up" : "Looked up", detail: step.detail };
  const own = /__delegate$/.test(step.name);
  if (what === "agent" && !own) return { verb: "Helper", detail: oneLine(step.detail) };
  const name = NAMED[what] ?? step.name;
  const { verb, detail } = stepWords({ kind: "tool", name, detail: step.detail }, live);
  return { verb: plain(verb), detail: oneLine(detail) };
}

const COUNTED: [BuildStep["what"], string, string, string][] = [
  ["edit", "changed", "file", "files"],
  ["read", "read", "file", "files"],
  ["command", "ran", "command", "commands"],
  ["search", "searched", "time", "times"],
  ["web", "looked up", "page", "pages"],
];

const TAKEN = /__take_changes$/;
/** Said only when nothing else happened. */
const QUIET = /__(wait_for_helpers|read_helper)$/;

/** "Changed 1 file and ran 2 commands". A file counts once, however often it was opened. */
export function groupLine(steps: Step[]): string {
  const said = COUNTED.map(([what, verb, one, many]) => {
    const hits = steps.filter((s) => whatOf(s) === what && !PAGE.test(s.name));
    const n = one === "file" ? new Set(hits.map((s) => s.detail)).size : hits.length;
    return n ? `${verb} ${n} ${n === 1 ? one : many}` : "";
  }).filter(Boolean);
  const own = steps.filter((s) => PAGE.test(s.name)).length;
  if (own) said.push(`used its page ${own} ${own === 1 ? "time" : "times"}`);
  const others = steps.filter((s) => !COUNTED.some(([what]) => what === whatOf(s)));
  const taken = others.filter((s) => TAKEN.test(s.name));
  const used = others.filter((s) => !TAKEN.test(s.name) && !QUIET.test(s.name)).length;
  if (used) said.push(`used ${used} ${used === 1 ? "tool" : "tools"}`);
  if (taken.length) {
    const from = new Set(taken.map((s) => s.detail)).size;
    said.push(`took in the changes of ${from} ${from === 1 ? "helper" : "helpers"}`);
  }
  const newest = steps.at(-1);
  if (said.length === 0 && newest) return stepLine(newest).verb;
  const last = said.pop() ?? "";
  const text = said.length ? `${said.join(", ")} and ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
