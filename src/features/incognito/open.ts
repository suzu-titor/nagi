/** The ways into an incognito window, and what the other windows need to know of one. */
import { AppError, call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { type MenuItem, openMenu, showToast } from "../../ui";
import { keysOf } from "../shell/shortcuts";

/** Opens an incognito window, or a link in the one there is. */
export function newIncognito(url: string | null = null): void {
  call("incognito_open", { url }).catch((cause) =>
    showToast(
      cause instanceof AppError && cause.code !== "internal"
        ? cause.message
        : "Couldn't open an incognito window. Try again.",
      { error: true },
    ),
  );
}

/** The other systems' web views have no window of that kind in Nagi yet. */
export const incognitoItems = (): MenuItem[] =>
  isWindows()
    ? [
        {
          label: "New incognito window",
          icon: "incognito",
          hint: keysOf("incognito"),
          onSelect: () => newIncognito(),
        },
      ]
    : [];

/** The menu of the button that opens a tab. */
export function newTabMenu(
  e: MouseEvent & { currentTarget: HTMLElement },
  open: () => unknown,
): void {
  e.preventDefault();
  e.stopPropagation();
  openMenu(e.currentTarget, "New tab", [
    { label: "New tab", icon: "plus", hint: keysOf("newTab"), onSelect: () => void open() },
    ...incognitoItems(),
  ]);
}

const BOOKMARKS = "nagi-bookmarks";

/** Tells the other windows that a bookmark was made or removed in an incognito one. */
export function tellBookmarks(): void {
  const channel = new BroadcastChannel(BOOKMARKS);
  channel.postMessage(null);
  channel.close();
}

/** Hears of that. */
export function onBookmarks(changed: () => void): () => void {
  const channel = new BroadcastChannel(BOOKMARKS);
  channel.onmessage = changed;
  return () => channel.close();
}
