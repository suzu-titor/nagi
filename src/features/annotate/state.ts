/**
 * Notes about parts of a page, for the message that is being written. What was pointed at comes
 * from the core. The words are written here, where no page can see them.
 */
import { createSignal } from "solid-js";
import type { Picked, PickMode, PickStep } from "../../lib/commands/pick";
import type { ContextAttachment } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { showToast } from "../../ui";
import { addContext, focusComposer } from "../conversation";

export interface Remark {
  id: string;
  part: Picked;
  note: string;
}

const [picking, setPicking] = createSignal<{ tabId: string; mode: PickMode } | null>(null);
/** What a note is being written about. */
const [part, setPart] = createSignal<Picked | null>(null);
const [remarks, setRemarks] = createSignal<readonly Remark[]>([]);

export { part, picking, remarks };

/** The words so far. They stay when another part is taken for them. */
export const [words, setWords] = createSignal("");

const plain = (e: unknown) =>
  e instanceof AppError ? e.message : "That didn't work. Load the page again and try once more.";

let heard = false;
function listen(): void {
  if (heard) return;
  heard = true;
  void on("pick:picked", (found) => {
    if (picking()?.tabId !== found.tabId) return;
    setPart(found);
    // The page had the keyboard, and the note needs it.
    void call("browser_focus_ui").catch(() => {});
  });
  void on("pick:moved", ({ tabId, spot }) => {
    setPart((now) => (now?.tabId === tabId ? { ...now, spot } : now));
  });
  void on("pick:ended", ({ tabId }) => {
    if (picking()?.tabId === tabId) forget();
  });
  void on("pick:missed", ({ tabId }) => {
    if (picking()?.tabId !== tabId) return;
    showToast("That part could not be read. Choose another one.");
    void goOn();
  });
}

const forget = () => {
  setPicking(null);
  setPart(null);
  setWords("");
};

/** Points at the next part, in the same way as before. */
async function goOn(): Promise<void> {
  setPart(null);
  const now = picking();
  if (!now) return;
  try {
    await call("pick_start", { id: now.tabId, mode: now.mode });
  } catch (e) {
    forget();
    showToast(plain(e));
  }
}

export async function startPicking(tabId: string, mode: PickMode = "element"): Promise<void> {
  listen();
  const before = picking();
  if (before && before.tabId !== tabId) stopPicking();
  setPicking({ tabId, mode });
  await goOn();
}

/** The notes stay, for they may still go into the message. */
export function stopPicking(): void {
  const now = picking();
  if (!now) return;
  forget();
  void call("pick_end", { id: now.tabId }).catch(() => {});
}

export function stepTo(to: PickStep): void {
  const now = picking();
  if (now) void call("pick_step", { id: now.tabId, to }).catch((e) => showToast(plain(e)));
}

/** The page was loaded again, and does not know of the pointing any more. */
export const pageLoaded = (tabId: string) => {
  if (picking()?.tabId === tabId && !part()) void goOn();
};

/** Leaves this part alone and points at another. */
export const skip = () => {
  setWords("");
  void goOn();
};

function keep(): void {
  const about = part();
  if (!about) return;
  setRemarks((all) => [...all, { id: crypto.randomUUID(), part: about, note: words().trim() }]);
  setWords("");
}
export const keepNote = () => {
  keep();
  void goOn();
};
export const dropNote = (id: string) => setRemarks((all) => all.filter((r) => r.id !== id));

/** The picture goes where the other pictures of messages are. Without one the words still do. */
async function pictureFor(src: string | null): Promise<string | null> {
  if (!src) return null;
  const data = src.slice(src.indexOf(",") + 1);
  const kept = await call("upload_keep", { name: "Part of a page.png", type: "image/png", data });
  return kept.id;
}

/** Puts every note on the message that is being written, the one just written too. */
export async function addToMessage(): Promise<void> {
  keep();
  const all = remarks();
  stopPicking();
  for (const { id, part, note } of all) {
    const image = await pictureFor(part.picture).catch(() => null);
    const { url, selector, html, styles, text } = part;
    const title = part.region ? `Area in ${part.name}` : part.name;
    const about = { id, title, url, selector, html, styles, text, image };
    const item: ContextAttachment = { kind: "element", ...about, ...(note && { note }) };
    // The message is full and says so. What is left waits here.
    if (!addContext(item)) break;
    dropNote(id);
  }
  focusComposer();
}
