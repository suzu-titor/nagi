import { createComputed, createEffect, on, onCleanup } from "solid-js";
import { session } from "../../lib/app-state";
import { after, play, stand } from "../../ui";
import { openPanels } from "../shell/view";

const covering = () => session.notebookFull && openPanels().includes("notebook");

/** What puts something of the size of `whole` where `part` is. */
const into = (part: DOMRect, whole: DOMRect) =>
  `translate(${part.left - whole.left}px, ${part.top - whole.top}px) scale(${part.width / whole.width}, ${part.height / whole.height})`;

/**
 * A notebook opened from the home grows out of the page in its picture, and goes back into it.
 * The home and the notebook are never on screen together, so a copy stands in for the one that
 * has gone. Either way can be turned round before it has ended.
 */
export function useGrowth(root: () => HTMLElement | undefined): void {
  /** The copy that is on screen, and how to be rid of it. */
  let copy: { el: HTMLElement; done: () => void } | null = null;
  const clear = () => copy?.done();
  onCleanup(clear);

  const keep = (el: HTMLElement | undefined): HTMLElement | undefined => {
    if (!el) return undefined;
    const mine = {
      el,
      done: () => {
        el.remove();
        if (copy === mine) copy = null;
      },
    };
    copy = mine;
    return el;
  };
  const sheet = () =>
    root()?.closest(".sh")?.querySelector<HTMLElement>('.sh-right[data-panel="notebook"]');
  const pageOf = (id: string | null) =>
    id
      ? root()?.querySelector<HTMLElement>(`[data-notebook="${CSS.escape(id)}"] .out-page`)
      : undefined;
  const isSeen = (at: DOMRect | undefined): at is DOMRect =>
    !!at && at.width > 0 && at.bottom > 0 && at.top < innerHeight;

  const open = () => {
    const from = copy ? copy.el.getBoundingClientRect() : pageOf(id())?.getBoundingClientRect();
    clear();
    const center = root()?.closest<HTMLElement>(".sh-center");
    if (!isSeen(from) || !center) return;
    const desk = keep(stand(center));
    if (!desk) return;
    const mine = copy;
    queueMicrotask(() => {
      const el = sheet();
      const whole = el?.getBoundingClientRect();
      const moving =
        el && whole?.width && el.dataset.full !== undefined
          ? play(el, [{ transform: into(from, whole) }, { transform: "none" }], "--t-book")
          : undefined;
      if (!el || !moving) return mine?.done();
      el.dataset.growing = "";
      after(moving, () => {
        delete el.dataset.growing;
        mine?.done();
      });
    });
  };
  const close = () => {
    clear();
    const el = sheet();
    const notebook = id();
    if (!el || el.dataset.full === undefined || !pageOf(notebook)) return;
    const paper = keep(stand(el));
    if (!paper) return;
    const mine = copy;
    const { left, top } = paper.style;
    const whole = new DOMRect(
      Number.parseFloat(left),
      Number.parseFloat(top),
      Number.parseFloat(paper.style.width),
      Number.parseFloat(paper.style.height),
    );
    paper.style.zIndex = "2";
    queueMicrotask(() => {
      const page = pageOf(notebook);
      const to = page?.getBoundingClientRect();
      const moving = isSeen(to)
        ? play(
            paper,
            [
              { transform: paper.style.transform, opacity: 1 },
              { opacity: 1, offset: 0.6 },
              { transform: into(to, whole), opacity: 0 },
            ],
            "--t-book",
            { fill: "forwards" },
          )
        : undefined;
      if (moving) after(moving, () => mine?.done());
      else mine?.done();
    });
  };
  const id = () => session.openNotebookId;
  /** What was chosen is hidden now, so the keyboard goes on from what took its place. */
  const carryOn = (opened: boolean) => {
    const at = document.activeElement;
    if (at && at !== document.body && (at as HTMLElement).offsetParent) return;
    const next = opened
      ? sheet()?.querySelector<HTMLElement>(".notebook")
      : pageOf(id())?.closest<HTMLElement>("button");
    next?.focus({ preventScroll: true });
  };
  // Before anything on screen changes, while what is about to go still has its place.
  createComputed(on(covering, (now) => (now ? open() : close()), { defer: true }));
  createEffect(
    on(covering, (now) => void requestAnimationFrame(() => carryOn(now)), { defer: true }),
  );
}
