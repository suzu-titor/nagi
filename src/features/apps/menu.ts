import type { SideApp } from "../../lib/prefs/apps";
import type { MenuItem } from "../../ui";
import {
  apps,
  changeApp,
  live,
  moveApp,
  openAsTab,
  popIn,
  popOut,
  reloadApp,
  removeApp,
} from "./state";

/** Everything that can be done with one app, from the rail or its panel. */
export function appMenu(app: SideApp): MenuItem[] {
  const at = apps().items.findIndex((a) => a.id === app.id);
  const page = live[app.id];
  const popped = !!page?.popped;
  return [
    { label: "Open as a tab", icon: "browse", onSelect: () => openAsTab(app.id) },
    {
      label: "Reload",
      icon: "reload",
      disabled: !page?.live,
      onSelect: () => reloadApp(app.id),
    },
    popped
      ? { label: "Bring back into Nagi", icon: "rail", onSelect: () => popIn(app.id) }
      : { label: "Open in its own window", icon: "popout", onSelect: () => popOut(app.id) },
    "separator",
    {
      label: "Mute sound",
      checked: app.muted,
      onSelect: () => changeApp(app.id, { muted: !app.muted }),
    },
    {
      label: "Keep running when closed",
      checked: app.background,
      onSelect: () => changeApp(app.id, { background: !app.background }),
    },
    {
      label: "Show notifications",
      checked: app.notify,
      onSelect: () => changeApp(app.id, { notify: !app.notify }),
    },
    {
      label: "Stay open beside the page",
      checked: app.pinned,
      onSelect: () => changeApp(app.id, { pinned: !app.pinned }),
    },
    "separator",
    { label: "Move up", disabled: at <= 0, onSelect: () => moveApp(app.id, at - 1) },
    {
      label: "Move down",
      disabled: at >= apps().items.length - 1,
      onSelect: () => moveApp(app.id, at + 1),
    },
    { label: "Remove from the rail", icon: "trash", onSelect: () => removeApp(app.id) },
  ];
}
