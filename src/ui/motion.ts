import { createComputed, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { setOverlays } from "../lib/app-state";

/**
 * The movements CSS cannot do by itself: leaving, gliding and closing up.
 * Nothing here delays an action or runs while the window is idle. Durations and
 * distances come from the tokens in styles/motion.css.
 */

/** What Windows says, unless the person chose otherwise for Nagi. */
export const reducedMotion = () => {
  const chosen = document.documentElement.dataset.motion;
  if (chosen === "less" || chosen === "full") return chosen === "less";
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
};

const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function duration(name: string): number {
  const value = token(name);
  const number = Number.parseFloat(value);
  if (!Number.isFinite(number)) return 0;
  return value.endsWith("ms") ? number : number * 1000;
}

/**
 * New words on paper that stays: the parts fade in where they are, from as far as an earlier
 * fade had got. A part with a native page is left alone, since the page draws over it.
 */
export function appear(parts: Iterable<Element | null | undefined>, time = "--t-tab"): void {
  if (reducedMotion()) return;
  for (const part of parts) {
    if (!part || holdsPage(part)) continue;
    const running = part.getAnimations?.().length ? getComputedStyle(part).opacity : 0;
    play(part, [{ opacity: Number(running) < 1 ? running : 0 }, { opacity: 1 }], time);
  }
}

const MOVES = ["transform", "translate", "scale", "rotate"];

/** With reduced motion only the fade is left. */
function still(frames: Keyframe[]): Keyframe[] {
  return frames.map((frame) =>
    Object.fromEntries(Object.entries(frame).filter(([key]) => !MOVES.includes(key))),
  );
}

/** Plays a movement on an element. Returns nothing where the browser cannot animate. */
export function play(
  el: Element,
  frames: Keyframe[],
  time: string,
  options: KeyframeAnimationOptions & { ease?: string } = {},
): Animation | undefined {
  if (typeof el.animate !== "function") return undefined;
  const reduced = reducedMotion();
  const ms = duration(reduced ? "--t-fade" : time);
  if (!ms) return undefined;
  const { ease = "--ease", ...rest } = options;
  return el.animate(reduced ? still(frames) : frames, {
    duration: ms,
    easing: token(ease) || "ease-out",
    ...rest,
  });
}

/** While this is above zero, something is on its way out and native pages hold still. */
const [leaving, setLeaving] = createSignal(0);
export const settling = () => leaving() > 0;

/** Ids and hooks that would make the copy answer for the real thing. */
const HOOKS = [
  "id",
  "role",
  "aria-label",
  "aria-labelledby",
  "autofocus",
  "data-region",
  "data-page",
  "data-tab",
  "data-line",
  "data-thread",
  "data-book",
  "data-value",
  "data-row",
  "data-open",
];

/** A copy that only looks like the element: not reachable, not findable. */
function ghostOf(el: HTMLElement): HTMLElement {
  let copy = el.cloneNode(true) as HTMLElement;
  if (copy.tagName === "DIALOG") {
    // A second <dialog> would be a second dialog to anyone looking for one.
    const plain = document.createElement("div");
    for (const a of copy.attributes) plain.setAttribute(a.name, a.value);
    plain.append(...copy.childNodes);
    copy = plain;
  }
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    for (const hook of HOOKS) node.removeAttribute(hook);
  }
  const typed = el.querySelectorAll<HTMLInputElement>("input, textarea");
  copy.querySelectorAll<HTMLInputElement>("input, textarea").forEach((field, i) => {
    field.value = typed[i]?.value ?? "";
  });
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.dataset.leaving = "";
  return copy;
}

/** Puts the copy's scrolled areas where the original's were. Needs the copy on the page. */
function keepScroll(from: Element, to: Element) {
  const sources = [from, ...from.querySelectorAll("*")];
  const copies = [to, ...to.querySelectorAll("*")];
  sources.forEach((source, i) => {
    const copy = copies[i];
    if (copy && source.scrollTop) copy.scrollTop = source.scrollTop;
  });
}

const boxStyle = (box: DOMRect) => ({
  position: "fixed",
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
  margin: "0",
  "max-width": "none",
  "max-height": "none",
  "pointer-events": "none",
});

function place(el: HTMLElement, styles: Record<string, string>) {
  for (const [key, value] of Object.entries(styles)) el.style.setProperty(key, value);
}

/** Runs once, when the movement ends or is cut short, even if frames stop coming. */
export function after(animation: Animation, done: () => void) {
  let ran = false;
  const once = () => {
    if (ran) return;
    ran = true;
    clearTimeout(timer);
    done();
  };
  const timer = setTimeout(once, Number(animation.effect?.getTiming().duration ?? 0) + 120);
  animation.finished.then(once, once);
  return once;
}

/**
 * Shows an element on its way out, as a copy. The real one goes at once, so
 * closing never waits. `overlay` keeps native pages out of the way until the
 * copy has gone, since they would draw over it.
 */
export function leave(
  el: HTMLElement,
  to: Keyframe | Keyframe[],
  options: { time?: string; overlay?: boolean; ease?: string; origin?: string } = {},
): void {
  if (typeof el.animate !== "function" || !el.isConnected) return;
  // Start from wherever an interrupted entrance had got to.
  const now = getComputedStyle(el);
  const from = {
    opacity: now.opacity,
    transform: now.transform,
    translate: now.translate,
    scale: now.scale,
  };
  for (const running of el.getAnimations()) running.cancel();
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const behind =
    el.tagName === "DIALOG" ? getComputedStyle(el, "::backdrop").backgroundColor : undefined;

  const copy = ghostOf(el);
  place(copy, {
    ...boxStyle(box),
    "z-index": "70",
    "transform-origin": options.origin ?? now.transformOrigin,
  });
  let veil: HTMLElement | undefined;
  if (behind) {
    veil = document.createElement("div");
    veil.dataset.leaving = "";
    veil.setAttribute("aria-hidden", "true");
    place(veil, {
      position: "fixed",
      inset: "0",
      "z-index": "69",
      background: behind,
      "pointer-events": "none",
    });
    document.body.append(veil);
  }
  document.body.append(copy);
  keepScroll(el, copy);

  const time = options.time ?? "--t-pop-out";
  const animation = play(copy, [from, ...[to].flat()], time, {
    ease: options.ease ?? "--ease",
    fill: "forwards",
  });
  if (!animation) {
    copy.remove();
    veil?.remove();
    return;
  }
  if (veil) play(veil, [{ opacity: 1 }, { opacity: 0 }], time, { fill: "forwards" });
  if (options.overlay) setOverlays((n) => n + 1);
  const key = el.classList[0] ?? "";
  const done = after(animation, () => {
    copy.remove();
    veil?.remove();
    if (copies.get(key) === done) copies.delete(key);
    if (options.overlay) setOverlays((n) => Math.max(0, n - 1));
  });
  copies.set(key, done);
}
/** What is on its way out, by the first class of what it is a copy of. */
const copies = new Map<string, () => void>();
/** It is back before its copy has gone, which would lie over it. */
export const comesBack = (el: HTMLElement): void => copies.get(el.classList[0] ?? "")?.();

/**
 * A copy of an element, standing where the element is now, for a movement between two
 * places that are never on screen together. Whoever asks for it takes it away again.
 */
export function stand(el: HTMLElement): HTMLElement | undefined {
  if (typeof el.animate !== "function" || !el.isConnected || reducedMotion()) return undefined;
  const { transform, borderRadius } = getComputedStyle(el);
  for (const running of el.getAnimations()) running.cancel();
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return undefined;
  const copy = ghostOf(el);
  place(copy, {
    ...boxStyle(box),
    display: "flex",
    transform,
    "transform-origin": "0 0",
    "border-radius": borderRadius,
  });
  (el.closest(".sh") ?? document.body).append(copy);
  keepScroll(el, copy);
  return copy;
}

/** The panel copies on their way out, so one that comes straight back starts from there. */
const panels = new Map<string, { inner: HTMLElement; done: () => void }>();
/** Two panels can share a side, such as the sidebar and Ask Nagi, so a side is not enough. */
const keyOf = (el: Element, edge: "left" | "right") =>
  `${edge} ${el.getAttribute("data-panel") ?? el.classList[0]}`;

/**
 * A native page is placed by measuring, so a panel holding one must not move:
 * the page would be put wherever the panel happened to be.
 */
const holdsPage = (el: Element) =>
  el.matches(".browser-pane") || el.querySelector(".browser-pane") !== null;

/**
 * How far a panel is from where it goes to: under an application beside it, the rail at its
 * side, or out past the window's edge.
 */
function beyond(el: HTMLElement, box: DOMRect, edge: "left" | "right"): number {
  const end = edge === "left" ? 0 : innerWidth;
  const ends = [...document.querySelectorAll(`:is(.ap-rail, .ap-panel)[data-side="${edge}"]`)]
    .filter((other) => other !== el)
    .map((other) => other.getBoundingClientRect())
    .filter((other) => other.width > 0)
    .map((other) => (edge === "left" ? other.right : other.left));
  const far =
    edge === "left" ? box.left - Math.max(end, ...ends) : Math.min(end, ...ends) - box.right;
  return Math.max(0, far);
}

function slideAway(el: HTMLElement, edge: "left" | "right") {
  if (typeof el.animate !== "function" || !el.isConnected || holdsPage(el)) return;
  if (reducedMotion()) return;
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const far = beyond(el, box, edge);
  const clip = document.createElement("div");
  clip.dataset.leaving = "";
  clip.setAttribute("aria-hidden", "true");
  // A little room above and below for the sheet's own shadow.
  place(clip, {
    ...boxStyle(box),
    top: `${box.top - 4}px`,
    height: `${box.height + 8}px`,
    left: `${edge === "left" ? box.left - far : box.left}px`,
    width: `${box.width + far}px`,
    padding: edge === "left" ? `4px 0 4px ${far}px` : `4px ${far}px 4px 0`,
    overflow: "hidden",
    "z-index": "40",
  });
  const inner = ghostOf(el);
  inner.hidden = false;
  // What had the desk behind it takes that along, or its words would lie over what is there now.
  const paper = getComputedStyle(el).backgroundColor;
  const bare = paper === "transparent" || /,\s*0\)$/.test(paper);
  place(inner, {
    ...{ width: "100%", height: "100%", margin: "0" },
    ...(bare ? { background: "var(--chrome)" } : {}),
  });
  clip.append(inner);
  (el.closest(".sh") ?? document.body).append(clip);
  keepScroll(el, inner);

  const away = `${edge === "left" ? "-" : ""}${box.width + far}px 0`;
  const animation = play(
    inner,
    [
      { translate: "0 0", opacity: 1 },
      { translate: away, opacity: 1 },
    ],
    "--t-side-out",
    { fill: "forwards" },
  );
  if (!animation) {
    clip.remove();
    return;
  }
  setLeaving((n) => n + 1);
  const key = keyOf(el, edge);
  const done = after(animation, () => {
    clip.remove();
    if (panels.get(key)?.inner === inner) panels.delete(key);
    setLeaving((n) => Math.max(0, n - 1));
  });
  panels.set(key, { inner, done });
}

/** Brings a part in from one side, from wherever its own copy had got to on its way out. */
export function slideIn(el: HTMLElement, edge: "left" | "right") {
  // The paper and the page are there at once, and only the words around the page come in.
  if (holdsPage(el)) {
    appear(el.children);
    return;
  }
  if (reducedMotion()) return;
  const interrupted = panels.get(keyOf(el, edge));
  const box = el.getBoundingClientRect();
  const far = beyond(el, box, edge);
  const out = edge === "left" ? -1 : 1;
  const copy = interrupted && getComputedStyle(interrupted.inner);
  const start = copy
    ? { shift: Number.parseFloat(copy.translate) || 0, opacity: copy.opacity }
    : { shift: out * (box.width + far), opacity: 0.4 };
  /** Cut where the rail at its side begins, which it comes out from under and not over. */
  const at = (shift: number) => {
    const cut = `${out * shift - far}px`;
    return {
      translate: `${shift}px 0`,
      clipPath: `inset(-24px ${edge === "right" ? cut : "-24px"} -24px ${edge === "left" ? cut : "-24px"})`,
    };
  };
  interrupted?.done();
  play(
    el,
    [
      { ...at(start.shift), opacity: start.opacity },
      { ...at(0), opacity: 1 },
    ],
    "--t-side",
  );
}

/**
 * A side panel slides in and out. The layout changes at once, so the page beside
 * a panel that is opening makes room first. A closing panel slides out before the
 * page grows over where it was.
 */
export function panelMotion(panel: {
  open: () => boolean;
  /** False while the whole layout is off screen, which is not a panel closing. */
  active: () => boolean;
  el: () => HTMLElement | null | undefined;
  edge: "left" | "right";
}): void {
  let was: boolean | undefined;
  let wasActive = false;
  // Before the DOM changes, while a closing panel still has its size.
  createComputed(() => {
    const open = panel.open();
    const active = panel.active();
    if (was && !open && active) {
      const el = panel.el();
      if (el) slideAway(el, panel.edge);
    }
  });
  createEffect(() => {
    const open = panel.open();
    const active = panel.active();
    if (open && was === false && active && wasActive) {
      const el = panel.el();
      if (el) slideIn(el, panel.edge);
    }
    was = open;
    wasActive = active;
  });
}

const MANY = 80;

/** Where the selected look was, and its colour, when the old choice has changed since. */
export interface GlideStart {
  box: DOMRect;
  background: string;
}

/**
 * The selected look travels from the old choice to the new one. The copy lives
 * only while it moves, so it takes its colours from whatever the theme says now.
 */
export function glide(from: HTMLElement, to: HTMLElement, at?: GlideStart): void {
  const parent = to.parentElement;
  if (!parent || typeof to.animate !== "function" || reducedMotion() || crossing) return;
  // Every row is styled anew for it, which costs more than it gives once there are this many.
  if (parent.childElementCount > MANY) return;
  /*
   * Everything is read here, together, and only then is anything changed. With many tabs each
   * turn from one to the other has the whole window's style worked out anew.
   */
  parent.setAttribute("data-glide", "");
  // A glide cut short carries on from where it had got to.
  const running = parent.querySelector<HTMLElement>(":scope > * > .ui-glide");
  const start = at?.box ?? (running ?? from).getBoundingClientRect();
  const look = getComputedStyle(to);
  // The new choice gives its own colour away to the copy.
  const background = look.backgroundColor;
  const [shadow, radius] = [look.boxShadow, look.borderRadius];
  const shape = look.getPropertyValue("corner-shape");
  const around = to.getBoundingClientRect();
  // The copy lies within the border.
  const end = {
    left: around.left + to.clientLeft,
    top: around.top + to.clientTop,
    width: around.width - (to.offsetWidth - to.clientWidth),
    height: around.height - (to.offsetHeight - to.clientHeight),
  };
  running?.parentElement?.removeAttribute("data-glide-to");
  running?.remove();

  const pill = document.createElement("span");
  pill.className = "ui-glide";
  pill.setAttribute("aria-hidden", "true");
  place(pill, {
    background,
    "box-shadow": shadow,
    "border-radius": radius,
    "corner-shape": shape,
  });
  to.setAttribute("data-glide-to", "");
  to.append(pill);
  const animation = end.width
    ? play(
        pill,
        [
          {
            transform: `translate(${start.left - end.left}px, ${start.top - end.top}px) scale(${start.width / end.width}, ${start.height / end.height})`,
            ...(at && { backgroundColor: at.background }),
          },
          { transform: "none", ...(at && { backgroundColor: background }) },
        ],
        "--t-tab",
      )
    : undefined;
  const clear = () => {
    pill.remove();
    if (parent.querySelector(":scope > * > .ui-glide")) return;
    to.removeAttribute("data-glide-to");
    // The new choice has its colour back at once. Asked for while the colour may not move yet,
    // or it would fade in from nothing where the copy has just gone.
    void look.backgroundColor;
    parent.removeAttribute("data-glide");
  };
  if (animation) after(animation, clear);
  else clear();
}

/** Glides the selection inside `root` each time `selected` changes. */
export function useGlide(
  root: () => HTMLElement | undefined,
  selected: () => unknown,
  find: string,
): void {
  let last: HTMLElement | null = null;
  const current = () => root()?.querySelector<HTMLElement>(find) ?? null;
  createEffect(
    on(selected, () => {
      const next = current();
      if (last && next && last !== next && last.isConnected && last.parentElement) {
        if (last.parentElement === next.parentElement) glide(last, next);
      }
      last = next;
    }),
  );
}

interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** More than this go at once when a whole group is folded away, and then they are just gone. */
const AT_ONCE = 6;

/** A row that has gone from its list fades where it stood, and nothing waits for it. */
function fadeWhere(list: HTMLElement, row: HTMLElement, was: Place, across: boolean): void {
  if (!was.width || !was.height) return;
  const copy = ghostOf(row);
  for (const el of [copy, ...copy.querySelectorAll("*")]) el.removeAttribute("aria-current");
  place(copy, {
    position: "absolute",
    left: `${was.left}px`,
    top: `${was.top}px`,
    width: `${was.width}px`,
    height: `${was.height}px`,
    "min-width": "0",
    margin: "0",
    "pointer-events": "none",
  });
  list.append(copy);
  // Cut away as the rows after it come over where it was, so that no words lie on others.
  const cut = (by: string) => (reducedMotion() ? {} : { clipPath: `inset(${by})` });
  const animation = play(
    copy,
    [
      { opacity: 1, ...cut("0px") },
      { opacity: 0, ...cut(across ? "0px 100% 0px 0px" : "0px 0px 100% 0px") },
    ],
    "--t-row",
    { fill: "forwards", ease: "--ease-row" },
  );
  if (animation) after(animation, () => copy.remove());
  else copy.remove();
}

/** What stands below a list, up to the end of what it scrolls in, and how far below its top. */
function below(list: HTMLElement): Map<HTMLElement, number> {
  const found = new Map<HTMLElement, number>();
  let at: HTMLElement | null = list;
  for (let depth = 0; at && depth < 4; depth += 1) {
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) {
      if (!(next instanceof HTMLElement) || next.offsetParent !== list.offsetParent) continue;
      if (next.offsetHeight) found.set(next, next.offsetTop - list.offsetTop);
    }
    at = at.parentElement;
    if (!at || at === list.offsetParent || /auto|scroll/.test(getComputedStyle(at).overflowY))
      break;
  }
  return found;
}

/**
 * Rows that join a list fade in, and the rows after them make room by sliding.
 * A row that leaves lets the rest close up, and with `leaving` it fades where it was, and what
 * stands below the list closes up as well. Only
 * membership counts: dragging and reordering move rows their own way.
 */
export function useListMotion(
  list: () => HTMLElement,
  options: { across?: () => boolean; leaving?: boolean } = {},
): void {
  onMount(() => {
    const el = list();
    if (typeof MutationObserver !== "function" || typeof el.animate !== "function") return;
    // What fades out is placed by its list.
    if (options.leaving && getComputedStyle(el).position === "static")
      el.style.position = "relative";
    let places = new Map<Element, Place>();
    const read = () =>
      new Map(
        [...el.children]
          .filter((row) => !row.hasAttribute("data-leaving"))
          .map((row) => {
            const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = row as HTMLElement;
            return [
              row,
              { left: offsetLeft, top: offsetTop, width: offsetWidth, height: offsetHeight },
            ];
          }),
      );
    const under = () =>
      options.leaving && !options.across?.() ? below(el) : new Map<HTMLElement, number>();
    places = read();
    let followers = under();
    const watcher = new MutationObserver(() => {
      const before = places;
      places = read();
      const stood = followers;
      followers = under();
      const survivors = [...places.keys()].filter((row) => before.has(row));
      // A whole new list, such as another project's, simply appears. The first row and the last
      // one have nobody beside them, and still come and go.
      if (!survivors.length && before.size + places.size !== 1) return;
      const changed = survivors.length !== before.size || survivors.length !== places.size;
      if (!changed) return;
      // As many as before: rows that were drawn anew, such as a download that got further.
      if (options.leaving && before.size === places.size) return;
      const across = options.across?.() ?? false;
      const gone = [...before].filter(([row]) => !places.has(row) && !row.isConnected);
      if (options.leaving && gone.length <= AT_ONCE) {
        for (const [row, was] of gone) {
          // One that was dragged away has gone with the pointer.
          if (row.matches("[data-carried], [data-lifted]")) continue;
          fadeWhere(el, row as HTMLElement, was, across);
        }
      }
      for (const [one, top] of followers) {
        const by = (stood.get(one) ?? top) - top;
        if (!by || holdsPage(one)) continue;
        play(one, [{ translate: `0 ${by}px` }, { translate: "0 0" }], "--t-row", {
          ease: "--ease-row",
        });
      }
      for (const [row, now] of places) {
        const old = before.get(row);
        if (old === undefined) {
          play(
            row,
            [
              { opacity: 0, translate: across ? "-8px 0" : "0 -8px" },
              { opacity: 1, translate: "0 0" },
            ],
            "--t-row",
            { ease: "--ease-row" },
          );
          continue;
        }
        const [x, y] = across ? [old.left - now.left, 0] : [0, old.top - now.top];
        // Along the top they share the room, so one that gets more of it is seen to grow.
        const more = across && !reducedMotion() ? Math.max(0, now.width - old.width) : 0;
        if (!x && !y && !more) continue;
        const cut = (by: number) =>
          more ? { clipPath: `inset(-6px ${by}px -6px -6px round 8px)` } : {};
        play(
          row,
          [
            { translate: `${x}px ${y}px`, ...cut(more) },
            { translate: "0 0", ...cut(-6) },
          ],
          "--t-row",
          { ease: "--ease-row" },
        );
      }
    });
    watcher.observe(el, { childList: true });
    // Sizes change without rows changing, so the places are read again then.
    const sized = new ResizeObserver(() => {
      places = read();
      followers = under();
    });
    sized.observe(el);
    onCleanup(() => {
      watcher.disconnect();
      sized.disconnect();
    });
  });
}

/** The same for any list whose rows come and go by themselves, given as its `ref`. */
export const rowsMove = (el: HTMLElement): void => useListMotion(() => el, { leaving: true });

/** Plays when `key` changes after the first time, for content swapped in place. */
export function useSwapIn(
  el: () => Element | null | undefined,
  key: () => unknown,
  frames: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }],
  time = "--t-tab",
): void {
  createEffect(
    on(
      key,
      () => {
        const target = el();
        if (target) play(target, frames, time);
      },
      { defer: true },
    ),
  );
}

/** Another of the same kind in a place that stays: its parts fade in. */
export function useAppear(parts: () => Iterable<Element | null | undefined>, key: () => unknown) {
  createEffect(
    on(
      key,
      (_, before) => {
        // From nothing, it is the place itself that comes in, or a first message being sent.
        if (before) appear(parts());
      },
      { defer: true },
    ),
  );
}

/** Applies a change of theme as a short crossfade of the interface. */
export function crossfade(update: () => void): void {
  if (typeof document.startViewTransition !== "function" || document.hidden) {
    update();
    return;
  }
  const root = document.documentElement;
  const transition = document.startViewTransition(() => {
    crossing = true;
    // What fades by itself would still be in its old colours in the picture of the new ones.
    root.setAttribute("data-crossing", "");
    try {
      update();
      void getComputedStyle(root).color;
    } finally {
      crossing = false;
    }
  });
  const over = () => root.removeAttribute("data-crossing");
  // Skipped or interrupted, the change has still been made.
  transition.ready.then(over, over);
  transition.finished.catch(() => {});
}
let crossing = false;
/** Whether a crossfade is making its change right now, which needs no movement of its own. */
export const isCrossing = () => crossing;
