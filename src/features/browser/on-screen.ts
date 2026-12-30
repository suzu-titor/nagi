import { createSignal } from "solid-js";
import { runtime } from "../../lib/app-state";

/** The tabs whose pages can be seen now, wherever in the window they are. */
const [onScreen, setOnScreen] = createSignal<readonly string[]>([]);

/** Set while an app fills the window, and what lies behind it cannot be seen. */
export const [covered, setCovered] = createSignal(false);

export const isOnScreen = (id: string) => onScreen().includes(id);

export function comesOnScreen(id: string): () => void {
  setOnScreen((all) => [...all, id]);
  return () =>
    setOnScreen((all) => {
      const at = all.indexOf(id);
      return all.filter((_, i) => i !== at);
    });
}

/**
 * The page that a key or a menu is about: the one asked for if it can be seen, else the only
 * one there is, such as the preview in Build.
 */
export function pageInSight(wanted: string | null | undefined): string | undefined {
  if (covered()) return undefined;
  const all = onScreen();
  const id = wanted && all.includes(wanted) ? wanted : all.length === 1 ? all[0] : undefined;
  return id && runtime[id]?.error ? undefined : id;
}
