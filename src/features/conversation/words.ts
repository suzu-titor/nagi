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
  elsewhere: "Its changes are in the original conversation",
  none: null,
};

const EFFORTS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Very high",
  max: "Highest",
};
/** How hard a model thinks. Null leaves it to the model. */
export const EFFORT = (effort: string | null): string =>
  effort === null ? "Its own default" : (EFFORTS[effort] ?? effort);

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
  if (tool === "Open a website") return "wants to open a website in its page";
  return `wants to use ${tool}`;
}

/** Short heading for an inline approval card in Build. */
export function approvalTitle(tool: string): string {
  if (/^(bash|powershell|shell)$/i.test(tool)) return "Command approval";
  if (/^(write|edit|multiedit|notebookedit)$/i.test(tool)) return "File change approval";
  if (/^web/i.test(tool)) return "Web request approval";
  if (tool === "Open a website") return "Website approval";
  return "Permission request";
}
