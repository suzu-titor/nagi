/** Every page of the open project without its text: what it is called, tagged with and points to. */
import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { saveSession, setSession, workspace } from "../../lib/app-state";
import type { PageCard } from "../../lib/contracts";
import { call } from "../../lib/ipc";

export const [cards, setCards] = createStore<PageCard[]>([]);
const [cardsProject, setCardsProject] = createSignal<string | null>(null);

/** The project whose cards are loaded. */
export { cardsProject };

let loads = 0;
/** Does nothing for a project that is not open. A failure leaves what was there. */
export async function loadCards(workspaceId: string): Promise<void> {
  if (workspace()?.id !== workspaceId) return;
  loads += 1;
  const mine = loads;
  try {
    const all = await call("note_cards", { workspaceId });
    if (mine !== loads) return;
    setCards(reconcile(all ?? [], { key: "id" }));
    setCardsProject(workspaceId);
  } catch {
    // Links then read as they are written, and the next change tries again.
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** After typing was saved, which happens every other second. */
export function cardsSoon(workspaceId: string): void {
  clearTimeout(timer);
  timer = setTimeout(() => void loadCards(workspaceId), 400);
}

export function clearCards(): void {
  loads += 1;
  setCards(reconcile([]));
  setCardsProject(null);
  setShownTag(null);
}

export const cardOf = (id: string) => cards.find((c) => c.id === id);
export const isTemplate = (id: string) => cardOf(id)?.template ?? false;

/** Every tag of the project with how many pages have it, the most used first. */
export function allTags(): { name: string; count: number }[] {
  const found = new Map<string, { name: string; count: number }>();
  for (const card of cards) {
    if (card.template) continue;
    for (const name of card.tags) {
      const key = name.toLowerCase();
      const known = found.get(key);
      if (known) known.count += 1;
      else found.set(key, { name, count: 1 });
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** `sea` also finds `sea/harbour`. */
export const hasTag = (card: PageCard, tag: string) => {
  const wanted = tag.toLowerCase();
  return card.tags.some((t) => {
    const name = t.toLowerCase();
    return name === wanted || name.startsWith(`${wanted}/`);
  });
};

/** The tag whose pages the library shows, or null. */
export const [shownTag, setShownTag] = createSignal<string | null>(null);
/** Leaves the page for the library with every page that has a tag. */
export function showTag(name: string): void {
  setShownTag(name);
  setSession({ openNotebookId: null, openNoteId: null });
  saveSession();
}
