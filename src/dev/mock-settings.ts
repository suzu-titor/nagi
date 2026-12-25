/** Mock backend for what Settings needs from the core. Development only, never shipped. */
import type { Handlers } from "./mock-tools";

export const settingsHandlers: Handlers = {
  keys_forward: () => null,
  app_restart: () => {
    location.reload();
    return null;
  },
};
