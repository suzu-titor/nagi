/** Taking a tab, or Browse, Research or Build, out of its window with the pointer. */
import { createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import { flushSession, session, workspace } from "../../lib/app-state";
import type { Carried, CarryAt, CarryPicture, WindowStart } from "../../lib/commands/windows";
import type { Layout } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { defaultSession } from "../../lib/session";
import { isMain, modesHere, say } from "../../lib/windows";
import { reducedMotion } from "../../ui/motion";
import { attempt } from "../shell/data";
import { colourOf, hexOf } from "./picture";

/** A pointer as the core counts: in physical pixels of the window. */
const at = (e: Pick<PointerEvent, "clientX" | "clientY">) => ({
  x: e.clientX * devicePixelRatio,
  y: e.clientY * devicePixelRatio,
});

/** The main window always keeps one of the three. */
export const canLeave = (mode: Layout) =>
  isMain() && workspace() !== null && modesHere().includes(mode) && modesHere().length > 1;

/** What the window of a tab or a mode starts from, once everything here is saved. */
async function startOf(what: Carried): Promise<WindowStart | null> {
  const here = workspace();
  if (!here) return null;
  let state = defaultSession();
  if (what.kind === "tab") {
    state.activeTabId = what.id;
    state.panels.browse.railOpen = false;
  } else {
    await Promise.allSettled([flushAll(), flushSession()]);
    state = structuredClone(unwrap(session));
    Object.assign(state, { layout: what.mode, youTime: null });
  }
  const paper = hexOf(colourOf("--ground"));
  return { workspaceId: here.id, session: state, paper, moves: !reducedMotion() };
}

const WHAT = "Couldn't open a window for that";

/** The same without the pointer, from a menu or the palette. */
export const openAside = (what: Carried) =>
  attempt(WHAT, async () => {
    const begin = await startOf(what);
    if (begin) await call("window_open", { what, begin });
  });

export interface Carry {
  move: (e: PointerEvent) => void;
  /** A better picture of the same thing. */
  picture: (picture: CarryPicture) => void;
  /** Puts it back where it was. */
  cancel: () => void;
  /** Lets go of it: it goes to the window under it, or becomes one. */
  drop: (e: PointerEvent) => Promise<unknown>;
}

/** Lifts something out of this window. Its picture follows the pointer from now on. */
export function carry(what: Carried, picture: CarryPicture, from: PointerEvent): Carry {
  let place = at(from);
  let told = place;
  let busy = true;
  let over = false;
  // One after another, so that nothing overtakes the lifting.
  let line: Promise<unknown> = call("carry_begin", { what, picture, ...place }).catch(() => {});
  const next = (work: () => Promise<unknown>) => {
    line = line.then(work).catch(() => {});
    return line;
  };
  const go = () => {
    busy = false;
    if (over || told === place) return;
    busy = true;
    told = place;
    void next(() => call("carry_move", told)).then(go);
  };
  void line.then(go);
  say({ kind: "carrying" });
  return {
    move: (e) => {
      place = at(e);
      if (!busy) go();
    },
    picture: (better) => {
      if (!over) void next(async () => over || call("carry_picture", { picture: better }));
    },
    cancel: () => {
      if (over) return;
      over = true;
      void next(() => call("carry_cancel"));
    },
    drop: async (e) => {
      if (over) return;
      over = true;
      const spot = at(e);
      await line;
      return attempt(WHAT, async () => {
        const begin = await startOf(what);
        if (!begin) return call("carry_cancel");
        return call("carry_drop", { begin, ...spot });
      });
    },
  };
}

/** What is being carried over this window from another one, in pixels of the interface. */
export const [over, setOver] = createSignal<CarryAt | null>(null);
export const placed = (e: CarryAt): CarryAt => ({
  what: e.what,
  x: e.x / devicePixelRatio,
  y: e.y / devicePixelRatio,
});
