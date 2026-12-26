import { runtime, setTabs, tabs } from "../../lib/app-state";
import type { Tab } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { type MenuItem, showToast } from "../../ui";
import { attempt } from "./data";
import { NEW_TAB } from "./sites";
import type { ShellActions } from "./types";

/** Often enough to be heard while the slider moves. */
const EVERY = 70;
/** Tabs whose sound is being sent. One at a time, or an older volume could arrive last. */
const sending = new Set<string>();
/** The pages that were said to need loading again, so that it is said once. */
const told = new Map<string, string>();

export const volumeOf = (tab: Tab) => tab.volume ?? 100;
export const silent = (tab: Tab) => !!tab.muted || volumeOf(tab) === 0;

export function setSound(
  id: string,
  change: { volume?: number; muted?: boolean },
  actions: ShellActions,
): void {
  setTabs((t) => t.id === id, change);
  if (sending.has(id)) return;
  sending.add(id);
  void send(id, actions).finally(() => sending.delete(id));
}

/** Tells the core what the tab is set to, until that is what it was told. */
async function send(id: string, actions: ShellActions): Promise<void> {
  const now = () => {
    const tab = tabs.find((t) => t.id === id);
    return tab && { volume: volumeOf(tab), muted: !!tab.muted };
  };
  let reached: boolean | undefined;
  for (let said = "", sound = now(); sound && said !== JSON.stringify(sound); sound = now()) {
    await new Promise((done) => setTimeout(done, EVERY));
    sound = now();
    if (!sound) return;
    said = JSON.stringify(sound);
    const args = { id, ...sound };
    reached = await attempt("Couldn't change the volume", () => call("tab_set_sound", args));
  }
  const url = runtime[id]?.url ?? tabs.find((t) => t.id === id)?.url;
  if (reached !== false || !url || told.get(id) === url) return;
  told.set(id, url);
  showToast("This page began to play before its volume could be changed", {
    action: { label: "Reload page", run: () => void actions.reload(id) },
  });
}

/** What the menu of a tab offers about its sound. */
export function soundItems(tab: Tab, actions: ShellActions): MenuItem[] {
  if ((runtime[tab.id]?.url ?? tab.url) === NEW_TAB) return [];
  return [
    "separator",
    {
      slider: "Volume",
      value: tab.muted ? 0 : volumeOf(tab),
      // Moving it is asking to hear the tab.
      onInput: (volume) => setSound(tab.id, { volume, muted: false }, actions),
    },
    {
      label: silent(tab) ? "Unmute tab" : "Mute tab",
      icon: silent(tab) ? "sound" : "muted",
      onSelect: () => {
        const on = { muted: false, volume: volumeOf(tab) || 100 };
        setSound(tab.id, silent(tab) ? on : { muted: true }, actions);
      },
    },
  ];
}
