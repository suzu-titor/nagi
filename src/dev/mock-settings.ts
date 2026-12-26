/** Mock backend for what Settings needs from the core. Development only, never shipped. */
import type { Handlers } from "./mock-tools";

export const settingsHandlers: Handlers = {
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
