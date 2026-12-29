import type { Handoff } from "../../lib/commands/handoffs";
import { providers } from "../conversation/state";

export const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const read = (h: Handoff) => h.detail.pages.filter((p) => p.state === "kept").length;

/** What it is doing right now, or how it ended, in one sentence. */
export function saying(h: Handoff): string {
  const { step, needs, problem, who } = h.detail;
  const name = providers()?.find((p) => p.id === who.provider)?.name ?? "The agent";
  if (h.kind === "build") {
    if (h.state === "working") {
      return needs === "answer" ? `${name} waits for your answer` : `${name} is building`;
    }
    if (h.state === "done") {
      return needs === "review" ? "Finished, with changes to look at" : "Finished";
    }
    return problem ? `Stopped. ${problem}` : "Stopped";
  }
  if (h.state === "done") {
    if (problem) return problem;
    return read(h) ? `Written from ${many(read(h), "source")}` : "Written from what was here";
  }
  if (h.state === "failed") return problem ?? "Something went wrong.";
  if (h.state === "stopped") return "Stopped";
  return {
    plan: "Working out what to search for",
    search: "Searching the web",
    read: read(h) ? `Reading, ${many(read(h), "page")} so far` : "Reading what it found",
    write: read(h) ? `Weighing ${many(read(h), "source")} and writing` : "Writing the research",
    work: "Working",
  }[step];
}
