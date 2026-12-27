/** What the message box of Build does with the conversation around it. */
import { type Accessor, createComputed, createEffect, on } from "solid-js";
import { play } from "../../ui";
import { hasAttachmentDrag, readDroppedAttachment } from "./attachments";
import { addContext, runs, threadId } from "./state";
import { addFiles } from "./uploads";

/** Less than this is not worth a movement. */
const FAR = 40;

/** The first message sends the box from the middle to the bottom, and it glides there. */
export function useGlideDown(frame: () => HTMLElement, onScreen: () => boolean): void {
  const now: [Accessor<number>, Accessor<string | null>] = [() => runs().length, threadId];
  let stood: number | null = null;
  // Before anything on screen has changed.
  createComputed(
    on(now, ([count, id], before) => {
      const same = before && (before[1] === id || before[1] === null);
      const first = same && before[0] === 0 && count > 0 && onScreen();
      stood = first ? frame().getBoundingClientRect().top : null;
    }),
  );
  createEffect(
    on(now, () => {
      if (stood === null) return;
      const way = stood - frame().getBoundingClientRect().top;
      stood = null;
      if (Math.abs(way) < FAR) return;
      play(frame(), [{ translate: `0 ${way}px` }, { translate: "0 0" }], "--t-side");
    }),
  );
}

/**
 * The whole conversation takes what is dropped on it, and what is typed while nothing else
 * has the keyboard goes into the box. Returns how to end that.
 */
export function takeIn(at: {
  root: HTMLElement;
  onScreen: () => boolean;
  back: () => void;
  over: (over: boolean) => void;
}): () => void {
  const area = at.root.closest<HTMLElement>(".cv") ?? at.root;
  const takes = (e: DragEvent) => hasAttachmentDrag(e) || e.dataTransfer?.types.includes("Files");
  const hears = {
    dragover: (e: DragEvent) => {
      if (!takes(e)) return;
      e.preventDefault();
      at.over(true);
    },
    dragleave: (e: DragEvent) => {
      if (!area.contains(e.relatedTarget as Node | null)) at.over(false);
    },
    drop: (e: DragEvent) => {
      at.over(false);
      if (!takes(e)) return;
      e.preventDefault();
      const dropped = readDroppedAttachment(e);
      if (dropped) addContext(dropped);
      else void addFiles([...(e.dataTransfer?.files ?? [])]);
      at.back();
    },
  };
  const typed = (e: KeyboardEvent) => {
    const now = document.activeElement;
    const loose = !now || now === document.body;
    const reading = now?.classList.contains("cv-scroll") && area.contains(now);
    if (!(loose || reading) || !at.onScreen()) return;
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    // The space bar goes on reading.
    if (e.key.length !== 1 || e.key === " ") return;
    if (!document.querySelector("dialog[open], .ui-menu, .ui-pop")) at.back();
  };
  for (const [name, hear] of Object.entries(hears)) {
    area.addEventListener(name, hear as EventListener);
  }
  document.addEventListener("keydown", typed);
  return () => {
    for (const [name, hear] of Object.entries(hears)) {
      area.removeEventListener(name, hear as EventListener);
    }
    document.removeEventListener("keydown", typed);
  };
}
