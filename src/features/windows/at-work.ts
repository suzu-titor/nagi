/** What would end with Nagi, so that nobody loses it by closing the window. */
import { createSignal } from "solid-js";
import { handoffs } from "../handoff/state";
import { downloads } from "../settings/downloads/store";
import { isWaiting, listThreads, newBuild } from "../t3";

const count = (n: number, one: string, more: string) => (n === 1 ? `A ${one}` : `${n} ${more}`);

/** One sentence for each kind. Empty when nothing is under way. */
export function atWork(): string[] {
  const builds = newBuild()
    ? listThreads().filter((t) => t.state === "working" || isWaiting(t)).length
    : 0;
  const researches = handoffs.filter((h) => h.kind === "research" && h.state === "working").length;
  const loads = downloads().filter((d) => d.state === "in_progress").length;
  return [
    builds && `${count(builds, "build is", "builds are")} still at work.`,
    researches && `${count(researches, "research is", "researches are")} still at work.`,
    loads && `${count(loads, "download is", "downloads are")} not finished.`,
  ].filter((said) => typeof said === "string");
}

type Verb = "Quit" | "Update" | "Restart";
export interface Ending {
  verb: Verb;
  what: string[];
  go: () => void;
}
/** The question that is on screen. */
export const [ending, setEnding] = createSignal<Ending | null>(null);

/** Goes on at once, or once the person has said that what is under way may end. */
export function unlessAtWork(verb: Verb, go: () => void): boolean {
  const what = atWork();
  if (what.length) setEnding({ verb, what, go });
  else go();
  return what.length === 0;
}
