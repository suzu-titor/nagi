/** The models that get the next message as well, each in a conversation of its own. */
import { createSignal } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import {
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  conversation,
  currentPlace,
  draft,
  runs,
  threadId,
} from "../conversation/state";

export interface Who {
  provider: AgentProvider["id"];
  model: string | null;
  effort: string | null;
}

/** As the core has it. */
export const MOST = 4;

const [picked, setPicked] = createSignal<{ at: number; list: Who[] }>({ at: -1, list: [] });
const same = (a: Who, b: Who) => a.provider === b.provider && a.model === b.model;

/** Only the first message of a new build can go to several. */
export const mayShare = () =>
  conversation.mode === "build" &&
  draft().mode === "build" &&
  runs().length === 0 &&
  !conversation.open?.thread.job;

/** Those besides the chosen one. They are forgotten when another conversation opens. */
export const others = (): Who[] => {
  threadId();
  const now = picked();
  return now.at === currentPlace() && mayShare() ? now.list : [];
};
const set = (list: Who[]) => setPicked({ at: currentPlace(), list });

export const forget = () => set([]);

const chosen = (): Who | null => {
  const provider = chosenProvider()?.id;
  return provider ? { provider, model: chosenModel(), effort: chosenEffort() } : null;
};
export const gets = (who: Who) =>
  others().some((o) => same(o, who)) || (chosen() !== null && same(chosen() as Who, who));

/** Adds a model, or takes it off again. The last one stays. Says whether there was room. */
export function toggle(who: Who): boolean {
  const list = others();
  const first = chosen();
  if (first && same(first, who)) {
    const [next, ...rest] = list;
    if (next) {
      choose(next);
      set(rest);
    }
    return true;
  }
  const left = list.filter((o) => !same(o, who));
  if (left.length === list.length && list.length + 2 > MOST) return false;
  set(left.length < list.length ? left : [...list, who]);
  return true;
}
