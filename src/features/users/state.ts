/** Who uses Nagi here. Each user has a data folder of their own, and changing over restarts Nagi. */
import { createSignal } from "solid-js";
import { flushSession } from "../../lib/app-state";
import { flushAll } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { askMain, comeHome, isMain } from "../../lib/windows";
import { type MenuItem, showToast } from "../../ui";
import { openSettings } from "../settings/state";

export interface User {
  id: string;
  name: string;
  symbol: string;
  /** When someone last left this user. 0 when that never happened. */
  used: number;
}
export interface Users {
  users: User[];
  current: string;
  ask: boolean;
  /** Someone has to say who is here first. */
  choose: boolean;
  /** The list was damaged and made again from the folders. */
  repaired: boolean;
}
export type Action =
  | { kind: "list" }
  | { kind: "asking" }
  | { kind: "save"; id: string | null; name: string; symbol: string }
  | { kind: "ask"; on: boolean }
  | { kind: "delete"; id: string }
  | { kind: "switch"; id: string; stop: boolean };

export const [users, setUsers] = createSignal<Users>();
export const current = () => users()?.users.find((u) => u.id === users()?.current);
export const [editing, setEditing] = createSignal<User>();
export const [warning, setWarning] = createSignal<User>();
/** The name of the user Nagi is about to open for. */
export const [opening, setOpening] = createSignal<string>();
export const add = () => setEditing({ id: "", name: "", symbol: "moon", used: 0 });

const say = (cause: unknown) =>
  showToast(cause instanceof AppError ? cause.message : "That did not work. Try again.", {
    error: true,
  });

let working = false;
export async function update(action: Action): Promise<boolean> {
  if (working) return false;
  working = true;
  try {
    const next = await call("user_change", { action });
    // Only the start asks. Changing the list later must not bring the question back.
    setUsers({ ...next, choose: false });
    return true;
  } catch (cause) {
    say(cause);
    return false;
  } finally {
    working = false;
  }
}

/** Nothing can be typed any more once it is being saved. Returns the way back. */
function hold(): () => void {
  const root = document.getElementById("root");
  const at = document.activeElement as HTMLElement | null;
  root?.setAttribute("inert", "");
  return () => {
    root?.removeAttribute("inert");
    at?.focus?.({ preventScroll: true });
  };
}

async function saveAll(): Promise<void> {
  if (!(await comeHome())) throw new Error("Another window has something that is not saved.");
  await flushAll(true);
  await flushSession();
  const { unsavedPages } = await import("../notebook");
  if (unsavedPages() > 0) throw new Error("A page is not saved.");
}

/** Saves everything and starts Nagi again for someone else. */
export async function switchTo(user: User, stop = false): Promise<void> {
  if (!isMain()) {
    // The main window may have something to ask first.
    void call("window_hand", { mode: null, task: null }).catch(() => {});
    return askMain("switchTo", user, stop);
  }
  if (working) return;
  if (user.id === current()?.id) {
    setUsers((now) => now && { ...now, choose: false });
    return;
  }
  working = true;
  setOpening(user.name);
  const release = hold();
  const back = () => {
    working = false;
    setOpening(undefined);
    release();
  };
  try {
    await saveAll();
  } catch {
    back();
    showToast(`Something could not be saved, so Nagi did not switch to ${user.name}. Try again.`, {
      error: true,
    });
    return;
  }
  try {
    await call("user_change", { action: { kind: "switch", id: user.id, stop } });
  } catch (cause) {
    back();
    if (cause instanceof AppError && cause.message === "busy") setWarning(user);
    else {
      setWarning(undefined);
      say(cause);
    }
  }
}

export function menu(): MenuItem[] {
  return [
    ...(users()?.users ?? []).map((u) => ({
      label: u.name,
      checked: u.id === current()?.id,
      onSelect: () => void switchTo(u),
    })),
    "separator",
    { label: "Add user", icon: "plus", onSelect: add },
    { label: "Manage users", icon: "settings", onSelect: () => openSettings("users") },
  ];
}

/** For the More menus. Someone who is alone finds users in Settings. */
export function userMenu(): MenuItem[] {
  const u = current();
  if (!u || users()?.users.length === 1) return [];
  return [{ label: u.name, icon: "person", items: menu() }];
}
