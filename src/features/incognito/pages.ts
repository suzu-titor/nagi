/** The tabs of an incognito window. They live in this module and nowhere else. */
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { PrivateAction, PrivateChange, PrivatePage } from "../../lib/commands/windows";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import type { Surface } from "../browser/BrowserPane";
import { endPageFullscreen } from "../shell/window-frame";

/** Closed tabs that can be opened again, while the window is there. */
const MOST_CLOSED = 30;

const [pages, setPages] = createStore<PrivatePage[]>([]);
const [active, setActive] = createSignal("");
const [closed, setClosed] = createSignal<string[]>([]);

export { active, closed, pages };

export const current = () => pages.find((p) => p.id === active());

let own = "";
let serial = 0;
/** The name of this window. Its pages are named after it, which is how the core tells whose they are. */
export function setWindow(label: string): void {
  own = label;
}

/** Leaves nothing for a window that would begin again in the same interface. */
export function forget(): void {
  setPages([]);
  setActive("");
  setClosed([]);
  serial = 0;
}

/** The core answers from several threads, so what is asked goes one after the other. */
let last: Promise<unknown> = Promise.resolve();
function ask(id: string, action: PrivateAction): Promise<string | null> {
  const next = last.then(() => call("incognito_page", { id, action }));
  last = next.catch(() => {});
  return next;
}
/** The same for what may fail unseen, such as going back in a page that has just closed. */
export const doOn = (id: string, action: PrivateAction): void =>
  void ask(id, action).catch(() => {});

export const surface: Surface = {
  show: (id, bounds) => ask(id, { kind: "show", bounds }),
  move: (id, bounds) => ask(id, { kind: "show", bounds }),
  hide: (id) => ask(id, { kind: "hide" }),
  snapshot: (id) => ask(id, { kind: "snapshot" }),
  reload: async (id) => reload(id),
  page: (id) => pages.find((p) => p.id === id),
};

export function choose(id: string): void {
  if (id === active() || !pages.some((p) => p.id === id)) return;
  endPageFullscreen();
  setActive(id);
}

/** A new tab, with a page or empty. An empty one costs nothing until it goes somewhere. */
export function open(url = ""): void {
  const id = `private-${own}-${++serial}`;
  const blank = { title: "", icon: null, back: false, forward: false, loading: false, error: null };
  setPages(pages.length, { id, url: "", ...blank });
  choose(id);
  if (url) go(url, id);
}

export function go(url: string, id = active()): void {
  setPages((p) => p.id === id, { url, title: "", icon: null, loading: true, error: null });
  ask(id, { kind: "navigate", url }).catch((cause) => {
    const message = cause instanceof AppError ? cause.message : "Try again.";
    setPages((p) => p.id === id, { loading: false, error: { code: "", message } });
  });
}

export function reload(id = active()): void {
  const page = pages.find((p) => p.id === id);
  // One that failed may never have come to be, so it has nothing to load again.
  if (page?.error) go(page.url, id);
  else if (page?.url) doOn(id, { kind: "reload" });
}

export function close(id = active()): void {
  const at = pages.findIndex((p) => p.id === id);
  const page = pages[at];
  if (!page) return;
  // As in any window of tabs, it ends with its last one.
  if (pages.length === 1) {
    void call("frame_action", { action: "close" });
    return;
  }
  const { url } = page;
  if (url) setClosed((all) => [...all, url].slice(-MOST_CLOSED));
  const next = pages[at + 1] ?? pages[at - 1];
  if (id === active() && next) choose(next.id);
  setPages(pages.filter((p) => p.id !== id));
  if (url) doOn(id, { kind: "close" });
}

export function reopen(): void {
  const url = closed().at(-1);
  if (!url) return void showToast("No tab was closed in this window.");
  setClosed((all) => all.slice(0, -1));
  open(url);
}

export function step(by: number): void {
  const at = pages.findIndex((p) => p.id === active());
  const next = pages[(at + by + pages.length) % pages.length];
  if (next) choose(next.id);
}

/** What the core says about a page. Returns the keys that were pressed in it, if it was that. */
export function changed(id: string, change: PrivateChange): string | undefined {
  if (!pages.some((p) => p.id === id)) return;
  const { popup, held, close: ended, combo, ...rest } = change;
  if (ended) close(id);
  else if (popup) open(popup);
  else if (held) {
    showToast("Nagi stopped this page from opening a window.", {
      action: { label: "Open it", run: () => open(held) },
    });
  } else if (combo) return id === active() ? combo : undefined;
  else setPages((p) => p.id === id, rest);
}
