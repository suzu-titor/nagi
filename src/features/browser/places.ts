/**
 * Which pages are up, and what is seen while they change places. A page that comes is shown
 * under the interface first, where it draws, and whatever was there stays until it has.
 */
import { createEffect, createRoot, createSignal } from "solid-js";
import { runtime } from "../../lib/app-state";

/** The pages that lie over the interface now. */
const [up, setUp] = createSignal<ReadonlySet<string>>(new Set());
export const isUp = (id: string) => up().has(id);
export function markUp(id: string, on: boolean): void {
  if (up().has(id) === on) return;
  const next = new Set(up());
  if (on) next.add(id);
  else next.delete(id);
  setUp(next);
}

/** A page that has drawn itself is there within moments. More is not worth an unseen window. */
const SOON = 800;
/** Resolves once a page is seen, or at once if there is none yet that could be. */
export function pageThere(id: string | null): Promise<void> {
  if (!id || !runtime[id]?.drawn) return Promise.resolve();
  return new Promise((done) =>
    createRoot((stop) => {
      const finish = () => {
        clearTimeout(late);
        stop();
        // It was raised just now, and is on the screen with the next pictures.
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      };
      const late = setTimeout(finish, SOON);
      createEffect(() => isUp(id) && finish());
    }),
  );
}

/** How many panes want each page on screen. In a split, two halves can trade theirs. */
const wanted = new Map<string, number>();
const returns = new Map<string, () => void>();
/** Resolves when a page that is let go of is wanted after all, so that nothing holds it up. */
export const wantedAgain = (id: string) =>
  isWanted(id) ? Promise.resolve() : new Promise<void>((done) => returns.set(id, done));
export const isWanted = (id: string) => wanted.has(id);
export function want(id: string): () => void {
  wanted.set(id, (wanted.get(id) ?? 0) + 1);
  returns.get(id)?.();
  returns.delete(id);
  return () => {
    const left = (wanted.get(id) ?? 1) - 1;
    if (left) wanted.set(id, left);
    else wanted.delete(id);
  };
}

/** Pages on their way out that still cover the place of the next one. */
const leaving = new Map<string, Promise<unknown>>();
export function leaves(id: string, covered: Promise<unknown>): void {
  leaving.set(id, covered);
  void covered.finally(() => leaving.get(id) === covered && leaving.delete(id));
}
/** Resolves once nobody would see this page go. */
export const outOfSight = (id: string): Promise<unknown> => leaving.get(id) ?? Promise.resolve();

/** The last look of pages that were left a while ago, for the moment they need to come back. */
const LOOKS = 8;
const looks = new Map<string, { src: string; size: string }>();
export function remember(id: string, size: string, src: string | null): void {
  looks.delete(id);
  if (!src) return;
  looks.set(id, { src, size });
  for (const oldest of looks.keys()) {
    if (looks.size <= LOOKS) break;
    looks.delete(oldest);
  }
}
/** Only at the size it was taken, or it would be stretched. */
export function lastLook(id: string, size: string): string | null {
  const look = looks.get(id);
  return look?.size === size ? look.src : null;
}
export const forgetLook = (id: string) => void looks.delete(id);
