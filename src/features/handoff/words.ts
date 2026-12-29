import type { Handoff } from "../../lib/commands/handoffs";
import { providers } from "../conversation/state";

export const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const read = (h: Handoff) => h.detail.pages.filter((p) => p.state === "kept").length;
const failedPages = (h: Handoff) => h.detail.pages.filter((p) => p.state === "failed").length;
const readingNow = (h: Handoff) => h.detail.pages.filter((p) => p.state === "reading").length;
const searchesDone = (h: Handoff) => h.detail.searches.filter((s) => s.found !== null).length;

export const startingBuild = (h: Handoff) =>
  h.kind === "build" && h.state === "working" && !h.threadId && !h.detail.serviceId;

/** What it is doing right now, or how it ended, in one sentence. */
export function saying(h: Handoff): string {
  const { step, needs, problem, who } = h.detail;
  const name = providers()?.find((p) => p.id === who.provider)?.name ?? "The agent";
  if (startingBuild(h)) return "Starting Build";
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
    const failed = failedPages(h);
    const base = read(h) ? `Written from ${many(read(h), "source")}` : "Written from what was here";
    return failed ? `${base} (${many(failed, "page")} could not be read)` : base;
  }
  if (h.state === "failed") return problem ?? "Something went wrong. Try again.";
  if (h.state === "stopped") return "Stopped";
  if (step === "search") {
    const total = h.detail.searches.length;
    const done = searchesDone(h);
    return total > 0 && done > 0
      ? `Searching the web, ${done} of ${total} queries done`
      : "Searching the web";
  }
  if (step === "read") {
    const kept = read(h);
    const failed = failedPages(h);
    const active = readingNow(h);
    // Avoid repeating "reading" ("Reading pages, reading 3 pages") before any page finishes.
    if (!kept && !failed && active) return `Reading ${many(active, "page")}`;
    const parts = [
      kept ? `${many(kept, "page")} kept` : active ? `${many(active, "page")} in progress` : "",
      failed ? `${failed} failed` : "",
    ].filter(Boolean);
    return parts.length ? `Reading pages, ${parts.join(", ")}` : "Reading what it found";
  }
  return {
    plan: "Working out what to search for",
    write: read(h) ? `Weighing ${many(read(h), "source")} and writing` : "Writing the research",
    work: "Working",
  }[step];
}
