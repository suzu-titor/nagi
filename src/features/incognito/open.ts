import { call } from "../../lib/ipc";
import { type MenuItem, openMenu, showToast } from "../../ui";
import { keysOf } from "../shell/shortcuts";

export function newIncognito(url: string | null = null) {
  void call("incognito_open", { url }).catch(() =>
    showToast("Couldn’t open an incognito window. Close another window and try again.", {
      error: true,
    }),
  );
}

export function incognitoItem(): MenuItem {
  return {
    label: "New incognito window",
    icon: "lock",
    hint: keysOf("incognito"),
    onSelect: () => newIncognito(),
  };
}

export function newTabMenu(e: MouseEvent & { currentTarget: HTMLElement }, open: () => unknown) {
  e.preventDefault();
  e.stopPropagation();
  openMenu(e.currentTarget, "New tab", [
    { label: "New tab", icon: "plus", hint: keysOf("newTab"), onSelect: () => void open() },
    incognitoItem(),
  ]);
}
