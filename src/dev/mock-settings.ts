/** Mock backend for what Settings needs from the core. Development only, never shipped. */

import type { Users } from "../features/users/state";
import type { Handlers } from "./mock-tools";

const asked = new URLSearchParams(location.search);
const users: Users = {
  users: [
    { id: "first", name: "Me", symbol: "sun", used: 0 },
    ...(asked.has("users")
      ? [
          { id: "a", name: "Avery", symbol: "wave", used: Date.now() - 86_400_000 },
          { id: "b", name: "Grandmother and the children", symbol: "leaf", used: 0 },
        ]
      : []),
  ],
  current: "first",
  ask: false,
  choose: asked.has("choose"),
  repaired: false,
};

export const settingsHandlers: Handlers = {
  user_change: ({ action }) => {
    if (action.kind === "ask") users.ask = action.on;
    if (action.kind === "delete") users.users = users.users.filter((u) => u.id !== action.id);
    if (action.kind === "save") {
      const { name, symbol } = action;
      const known = users.users.find((u) => u.id === action.id);
      if (known) Object.assign(known, { name, symbol });
      else users.users.push({ id: crypto.randomUUID(), name, symbol, used: 0 });
    }
    if (action.kind === "switch") {
      if (asked.has("busy") && !action.stop) throw { code: "internal", message: "busy" };
      users.current = action.id;
    }
    return structuredClone(users);
  },
  keys_forward: () => null,
  dictation_model: () => false,
  dictation_download: () => null,
  dictation_cancel: () => null,
  dictation_delete: () => null,
  dictation_text: () => "",
  update_status: () => ({ current: "0.0.0", found: null }),
  update_check: () => ({ current: "0.0.0", found: null }),
  update_fetch: () => ({ current: "0.0.0", found: null }),
  update_install: () => null,
  app_restart: () => {
    location.reload();
    return null;
  },
};
