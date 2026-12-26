import { createSignal } from "solid-js";
import { flushSession } from "../../lib/app-state";
import { flushAll } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { type MenuItem, showToast } from "../../ui";
import { openSettings } from "../settings/state";

export interface User {
  id: string;
  name: string;
  symbol: string;
}
export interface Users {
  users: User[];
  current: string;
  ask: boolean;
  choose: boolean;
  repaired: boolean;
}
export type Action =
  | { kind: "list" }
  | { kind: "save"; id: string | null; name: string; symbol: string }
  | { kind: "ask"; on: boolean }
  | { kind: "delete"; id: string }
  | { kind: "switch"; id: string; stop: boolean };
export const [users, setUsers] = createSignal<Users>();
export const current = () => users()?.users.find((u) => u.id === users()?.current);
export const [editing, setEditing] = createSignal<User>();
export const [warning, setWarning] = createSignal<User>();
export const [working, setWorking] = createSignal(false);
export const add = () => setEditing({ id: "", name: "", symbol: "◇" });

export async function update(action: Action) {
  if (working()) return false;
  setWorking(true);
  try {
    const result = await call("user_change", { action });
    setUsers(result);
    return true;
  } catch (error) {
    showToast((error as Error).message, { error: true });
    return false;
  } finally {
    setWorking(false);
  }
}

export async function switchTo(user: User, stop = false) {
  if (working()) return;
  if (user.id === current()?.id) {
    setUsers((s) => s && { ...s, choose: false });
    return;
  }
  setWorking(true);
  try {
    await flushAll(true);
    await flushSession();
    const { unsavedPages } = await import("../notebook");
    if (unsavedPages() > 0) throw new Error();
  } catch {
    showToast("Some changes could not be saved. Check your work and try again.", { error: true });
    setWorking(false);
    return;
  }
  try {
    await call("user_change", { action: { kind: "switch", id: user.id, stop } });
  } catch (error) {
    setWorking(false);
    if ((error as Error).message === "busy") setWarning(user);
    else showToast((error as Error).message, { error: true });
  }
}

export const label = (u: User) => `${u.symbol} ${u.name}`;
export function menu(): MenuItem[] {
  return [
    ...(users()?.users ?? []).map((u) => ({
      label: label(u),
      checked: u.id === current()?.id,
      disabled: u.id === current()?.id,
      onSelect: () => void switchTo(u),
    })),
    "separator",
    { label: "Add user", icon: "plus", onSelect: add },
    { label: "Manage users", icon: "settings", onSelect: () => openSettings("users") },
  ];
}
export function userMenu(): MenuItem[] {
  const u = current();
  return u ? [{ label: label(u), items: menu() }] : [];
}
