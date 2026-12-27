/** What the person can see in Nagi's other windows, so that nothing is brought up twice. */
import { createSignal } from "solid-js";
import type { ExtraWindow } from "../../lib/commands/windows";
import { isMain, type Said } from "../../lib/windows";
import { frameState } from "../shell/window-frame";

type Sight = Omit<Extract<Said, { kind: "sees" }>, "kind" | "label">;
const [sights, setSights] = createSignal<ReadonlyMap<string, Sight>>(new Map());

export const noted = ({ label, threadId, focused }: Extract<Said, { kind: "sees" }>): void => {
  setSights((all) => new Map(all).set(label, { threadId, focused }));
};
export const forgetWindows = (left: readonly ExtraWindow[]): void => {
  setSights(
    (all) => new Map([...all].filter(([id]) => id === "main" || left.some((w) => w.label === id))),
  );
};

export const seenElsewhere = (threadId: string) =>
  [...sights().values()].some((s) => s.threadId === threadId);
const othersInFront = () => [...sights().values()].some((s) => s.focused);
/** Whether any of Nagi's windows is the one the person works in. */
export const nagiInFront = () => frameState().focused || othersInFront();
/** Whether what comes up should come up in this window, and in no other. */
export const isFirst = () => frameState().focused || (isMain() && !othersInFront());
