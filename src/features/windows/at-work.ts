/** What would end with Nagi, so that nobody loses it by closing the window. */
import { createSignal } from "solid-js";
import { handoffs } from "../handoff/state";
import { downloads } from "../settings/downloads/store";
import { atWork as conversations } from "../shell/at-work";
import { isWorking, threadState } from "../shell/threads";
import { isWaiting, listThreads, newBuild } from "../t3";

const count = (n: number, one: string, more: string) => (n === 1 ? one : `${n} ${more}`);

/** One sentence for each kind. Empty when nothing is under way. */
export function atWork(): string[] {
  const builds = newBuild()
    ? listThreads().filter((t) => t.state === "working" || isWaiting(t)).length
    : 0;
  const working = handoffs.filter((h) => h.state === "working");
  const researches = working.filter((h) => h.kind === "research").length;
  // Those of Build, and of what was handed on, are said above by their own name.
  const named = new Set<string | null>([
    ...listThreads().map((t) => t.id),
    ...working.map((h) => h.threadId),
  ]);
  // By id, since one can be in more than one list.
  const talks = new Map(
    conversations()
      .filter((t) => !named.has(t.id))
      .map((t) => [t.id, threadState(t, null)]),
  );
  const states = [...talks.values()].filter(isWorking);
  const waits = states.filter((state) => state === "approval").length;
  const answers = states.length - waits;
  // One that was paused cannot go on after a restart either.
  const loads = downloads().filter((d) => ["in_progress", "paused"].includes(d.state)).length;
  return [
    builds && `${count(builds, "A build is", "builds are")} still at work.`,
    researches && `${count(researches, "A research is", "researches are")} still at work.`,
    answers && `${count(answers, "An answer is", "answers are")} still being written.`,
    waits && `${count(waits, "A conversation waits", "conversations wait")} for you.`,
    loads && `${count(loads, "A download is", "downloads are")} not finished.`,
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
