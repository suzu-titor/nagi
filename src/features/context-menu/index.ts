/**
 * The right click. WebView2 reports each one with the menu it would have drawn, in the
 * interface and on web pages alike, and waits while Nagi draws its own.
 */

import { runtime } from "../../lib/app-state";
import type { NativeMenu } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { openMenu } from "../../ui";
import { setPageStill } from "../../ui/overlay";
import { addContext, focusComposer } from "../conversation";
import { newIncognito } from "../incognito/open";
import { editorLink } from "../notebook/editor-link";
import { addPassage } from "../sticky";
import { interfaceRows, pageRows } from "./rows";

/** What was under the pointer, or under the keyboard when the menu key was pressed. */
interface Spot {
  target: Element;
  x: number;
  y: number;
  /** Opened with the mouse, and not the menu key. */
  quiet: boolean;
}

/** The choice goes back once, when the menu has closed. */
function answerer(token: number) {
  let chosen: number | null = null;
  let answered = false;
  const answer = () => {
    if (answered) return;
    answered = true;
    void call("menu_done", { token, command: chosen }).catch(() => {});
  };
  return {
    pick: (id: number) => {
      chosen = id;
    },
    answer,
    // A menu reports that it closed before it runs the chosen row.
    closed: () => queueMicrotask(answer),
  };
}

function addToMessage(text: string): void {
  const item = { kind: "note", id: crypto.randomUUID(), title: "Selected text" } as const;
  if (addContext({ ...item, content: text, sources: [] })) focusComposer();
}

async function inInterface(asked: NativeMenu, spot: Spot | null): Promise<void> {
  const { pick, answer, closed } = answerer(asked.token);
  const target = spot?.target ?? null;
  const editor = target?.closest(".cm-content")
    ? await import("./editor").then((m) => m.historyOf(target)).catch(() => undefined)
    : undefined;
  const rows = interfaceRows(asked, target, {
    pick,
    editor,
    ask: target ? editorLink()?.asker(target) : undefined,
    attach: document.querySelector(".cv-composer") ? addToMessage : undefined,
    copyText: (text) => void navigator.clipboard.writeText(text).catch(() => {}),
  });
  if (rows.length === 0) return answer();
  const label = asked.editable ? "Edit" : target?.closest("a[href]") ? "Link" : "Selected text";
  openMenu(spot ?? asked, label, rows, "start", closed);
}

async function onPage(
  asked: NativeMenu,
  id: string,
  focusPage?: (id: string) => void,
): Promise<void> {
  const { pick, answer, closed } = answerer(asked.token);
  const pane = document.querySelector(`.browser-pane[data-page-id="${CSS.escape(id)}"]`);
  // A click elsewhere takes the keyboard with it, and so does a note. Otherwise it goes back to
  // the page.
  let away = false;
  const words = asked.selection.trim();
  // In an incognito window a link opens in it anyway, and nothing of its pages is written down.
  const link = !focusPage && /^https?:/i.test(asked.link ?? "") ? asked.link : null;
  const rows = pageRows(asked.items, pick, {
    note:
      !focusPage && words && !asked.editable
        ? () => {
            away = true;
            addPassage(words, id);
          }
        : undefined,
    incognito: link && isWindows() ? () => newIncognito(link) : undefined,
  });
  if (!pane || rows.length === 0) return answer();
  if (asked.still) setPageStill({ id, src: asked.still });
  // The keys go to Nagi while its menu is open.
  void call("browser_focus_ui").catch(() => {});
  const outside = (e: Event) => {
    if (!(e.target as Element).closest?.(".ui-menu")) away = true;
  };
  window.addEventListener("pointerdown", outside, true);
  const { left, top } = pane.getBoundingClientRect();
  const at = { x: left + asked.x, y: top + asked.y, quiet: true };
  openMenu(at, "Page", rows, "start", () => {
    window.removeEventListener("pointerdown", outside, true);
    setPageStill(null);
    closed();
    // Once the page is shown again.
    setTimeout(() => {
      if (away || !pane.isConnected || !document.hasFocus()) return;
      if (focusPage) focusPage(id);
      else void call(runtime[id] ? "browser_focus" : "apps_focus", { id }).catch(() => {});
    }, 80);
  });
}

/**
 * Draws Nagi's menu for every right click that nothing else has taken. An incognito window says
 * how its pages get the keyboard back, because they are not among the others.
 */
export function attachContextMenu(focusPage?: (id: string) => void): () => void {
  let spot: Spot | null = null;
  // WebView2 reports the click after the document has seen it.
  const seen = (e: MouseEvent) => {
    const quiet = e.button === 2;
    spot = { target: e.target as Element, x: e.clientX, y: e.clientY, quiet };
  };
  window.addEventListener("contextmenu", seen, true);
  const stop = on("menu:open", (asked) => {
    void (asked.page ? onPage(asked, asked.page, focusPage) : inInterface(asked, spot));
  });
  return () => {
    window.removeEventListener("contextmenu", seen, true);
    void stop.then((off) => off());
  };
}
