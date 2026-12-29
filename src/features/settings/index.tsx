/** Settings, and the services whose switches live there. */
import { createEffect, createMemo, onCleanup, onMount } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { attempt } from "../shell/data";
import { bindShortcuts, keymap, PAGE_TOOLS, WINDOW_KEYS } from "../shell/shortcuts";
import { focusedTabId } from "../shell/view";
import { TaskLayers } from "../tasks/TaskLayers";
import { followDownloads } from "./downloads/store";
import { followPermissions, PermissionPrompt } from "./PermissionPrompt";
import { SettingsScreen } from "./Screen";
import { followLinks, type Opener, openLink } from "./startup";
import { closeSettings, openSettings } from "./state";
import { useUpdates } from "./updates";

export { DownloadsButton } from "./downloads/DownloadsButton";
export { freshStart, type Opener, startUp } from "./startup";
export { closeSettings, openSettings, settingsOpen } from "./state";

/** Everything Settings puts over the window, and what it keeps running. */
export function SettingsLayers(props: { actions: Opener }) {
  onMount(() => {
    const stops = [
      followDownloads(),
      followPermissions(),
      followLinks(props.actions),
      bindShortcuts({
        settings: ({ fromPage }) =>
          openSettings(undefined, undefined, fromPage ? (focusedTabId() ?? undefined) : undefined),
        history: ({ fromPage }) =>
          openSettings("privacy", "history", fromPage ? (focusedTabId() ?? undefined) : undefined),
        bookmarks: ({ fromPage }) =>
          openSettings(
            "general",
            "bookmarks",
            fromPage ? (focusedTabId() ?? undefined) : undefined,
          ),
      }),
    ];
    onCleanup(() => {
      for (const stop of stops) stop();
    });
  });

  useUpdates();

  // Pages hand over only the keys that do something, so the core learns each change.
  const combos = createMemo(() =>
    settings() ? [...keymap().keys(), ...WINDOW_KEYS].join(" ") : "",
  );
  const tools = createMemo(() =>
    [...keymap()].flatMap(([combo, id]) => (PAGE_TOOLS.has(id) ? [combo] : [])).join(" "),
  );
  createEffect(() => {
    const list = combos();
    const own = tools().split(" ").filter(Boolean);
    if (list) void call("keys_forward", { combos: list.split(" "), tools: own }).catch(() => {});
  });

  return (
    <>
      <SettingsScreen
        openUrl={(url) => {
          closeSettings();
          void attempt("Couldn't open that page", () => openLink(url, props.actions));
        }}
      />
      <PermissionPrompt />
      <TaskLayers actions={props.actions} />
    </>
  );
}
