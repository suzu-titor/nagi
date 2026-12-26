/** Mock backend for what Settings needs from the core. Development only, never shipped. */

import type { Users } from "../features/users/state";
import type { Handlers } from "./mock-tools";

const users: Users = {
  users: [{ id: "first", name: "Me", symbol: "●" }],
  current: "first",
  ask: false,
  choose: new URLSearchParams(location.search).has("choose"),
  repaired: false,
};

export const settingsHandlers: Handlers = {
  user_change: ({ action }) => {
    if (action.kind === "ask") users.ask = action.on;
    if (action.kind === "delete") users.users = users.users.filter((u) => u.id !== action.id);
    if (action.kind === "save") {
      const u = { id: action.id ?? crypto.randomUUID(), name: action.name, symbol: action.symbol };
      users.users = [...users.users.filter((item) => item.id !== u.id), u];
    }
    if (action.kind === "switch") users.current = action.id;
    return structuredClone(users);
  },
  keys_forward: () => null,
  update_status: () => ({ current: "0.0.0", found: null }),
  update_check: () => ({ current: "0.0.0", found: null }),
  update_fetch: () => ({ current: "0.0.0", found: null }),
  update_install: () => null,
  app_restart: () => {
    location.reload();
    return null;
  },
};
