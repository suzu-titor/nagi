import type { AgentRun, AgentRunState } from "../../lib/contracts";

/** What a run is doing, in the words used everywhere. */
export const STATE: Record<AgentRunState, string> = {
  queued: "Waiting for a free place",
  running: "Working",
  waiting: "Waiting for you",
  done: "Finished",
  failed: "Stopped with a problem",
  cancelled: "Stopped",
  interrupted: "Cut off when Nagi closed",
};

export const REVIEW: Record<AgentRun["review"], string | null> = {
  open: "Changes to review",
  accepted: "Changes added to your project",
  rejected: "Changes discarded",
  merged: "Changes went into the main work",
  continued: "Carried on in a later message",
  none: null,
};

export const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** The first line, cut at a word. */
export function firstLine(text: string, most = 80): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  if (line.length <= most) return line;
  return `${line.slice(0, most).replace(/\s+\S*$/, "")}…`;
}

/** What a tool request means, for someone who does not know the tool's name. */
export function wants(tool: string): string {
  if (/^(bash|powershell|shell)$/i.test(tool)) return "wants to run a command";
  if (/^(write|edit|multiedit|notebookedit)$/i.test(tool)) return "wants to change a file";
  if (/^web/i.test(tool)) return "wants to use the internet";
  return `wants to use ${tool}`;
}
