/** Whether Settings is on screen, and where in it. Imports nothing of the app, so anyone may. */
import { createSignal } from "solid-js";

export type CategoryId =
  | "general"
  | "users"
  | "search"
  | "appearance"
  | "layout"
  | "newtab"
  | "apps"
  | "privacy"
  | "performance"
  | "ai"
  | "tools"
  | "tasks"
  | "usage"
  | "research"
  | "keyboard";

/** A page of its own inside a category. */
export type ViewId = "history" | "permissions" | "downloads" | "bookmarks";

export interface Place {
  category: CategoryId;
  view?: ViewId;
  /** The page that had the keyboard, which gets it back on closing. */
  from?: string;
}

const [place, setPlace] = createSignal<Place | null>(null);
let last: CategoryId = "general";

export const settingsPlace = place;
export const settingsOpen = () => place() !== null;

/** Without a category it opens where it was last left. */
export function openSettings(category: CategoryId = last, view?: ViewId, from?: string): void {
  last = category;
  setPlace((now) => ({ category, view, from: now?.from ?? from }));
}

export function closeSettings(): void {
  setPlace(null);
}
