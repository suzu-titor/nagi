/**
 * Changing the arrangement from where it is seen: the menu of the sidebar and the tabs, and the
 * same choices in the command list. Settings, Layout, holds them too.
 */
import { produce, unwrap } from "solid-js/store";
import { saveSession, session, setSession } from "../../lib/app-state";
import { FRAME, type Frame, moveTabs, type Side, TAB_PLACES } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { type Command, type MenuItem, showToast } from "../../ui";
import { openSettings } from "../settings/state";
import type { ShellController } from "./controller";
import { patchPanels, saveSection } from "./data";
import { arrangement } from "./view";

/** The sidebar's ready widths. The bar beside it sets any other. */
export const SIDEBAR_WIDTHS = [
  { value: 200, label: "Narrow" },
  { value: defaultSession().panels.browse.rail, label: "Standard" },
  { value: 300, label: "Wide" },
];

const TO = { top: "to the top", left: "to the left", right: "to the right" } as const;

const save = (patch: Partial<Frame>) => void saveSection("frame", patch);
export const setSidebarWidth = (rail: number) => patchPanels({ rail });

const LAYOUTS = ["browse", "research", "build"] as const;
const sizes = () =>
  LAYOUTS.map((layout) => {
    const { rail, left, right, railOpen } = unwrap(session.panels[layout]);
    return { rail, left, right, railOpen };
  });
function setSizes(all: ReturnType<typeof sizes>): void {
  setSession(
    "panels",
    produce((panels) => {
      for (const [i, layout] of LAYOUTS.entries()) Object.assign(panels[layout], all[i]);
    }),
  );
  saveSession();
}

/** Puts the window back as a new one is arranged, with a way to undo that. */
export function resetLayout(): void {
  const before = { frame: arrangement(), sizes: sizes() };
  save(FRAME);
  const fresh = defaultSession().panels;
  setSizes(
    LAYOUTS.map((layout) => {
      const { rail, left, right, railOpen } = fresh[layout];
      return { rail, left, right, railOpen };
    }),
  );
  showToast("Layout reset.", {
    key: "layout-reset",
    action: {
      label: "Undo",
      run: () => {
        save(before.frame);
        setSizes(before.sizes);
      },
    },
  });
}

/** The menu of an empty part of the sidebar, of the tab strip or of the sidebar's button. */
export function layoutMenu(shell: ShellController): MenuItem[] {
  const now = arrangement();
  const rail = shell.panels().rail;
  const appRail = (side: Side): MenuItem => ({
    label: `App rail on the ${side}`,
    checked: now.apps === side,
    onSelect: () => save({ apps: side }),
  });
  return [
    ...TAB_PLACES.map((place) => ({
      label: `Move tabs ${TO[place]}`,
      checked: now.tabs === place,
      onSelect: () => save(moveTabs(arrangement(), place)),
    })),
    "separator",
    {
      label: shell.railOpen() ? "Collapse sidebar" : "Show sidebar",
      icon: "rail",
      onSelect: shell.toggleRail,
    },
    {
      label: "Compact tabs",
      checked: now.compactTabs,
      onSelect: () => save({ compactTabs: !now.compactTabs }),
    },
    {
      label: "Hide sidebar automatically",
      checked: now.compact,
      onSelect: () => save({ compact: !now.compact }),
    },
    {
      label: "Sidebar width",
      items: SIDEBAR_WIDTHS.map((width) => ({
        label: width.label,
        checked: rail === width.value,
        onSelect: () => setSidebarWidth(width.value),
      })),
    },
    "separator",
    appRail("left"),
    appRail("right"),
    "separator",
    { label: "Customize layout…", icon: "settings", onSelect: () => openSettings("layout") },
    { label: "Reset layout", icon: "reload", onSelect: resetLayout },
  ];
}

/** The same choices by name, each only when it would change something. */
export function layoutCommands(_shell: ShellController): Command[] {
  const now = arrangement();
  const command = (id: string, label: string, run: () => void): Command => ({
    id: `layout-${id}`,
    group: "Layout",
    label,
    icon: "rail",
    run,
  });
  const sides = (["left", "right"] as const).flatMap((side) =>
    (
      [
        ["apps", "App rail"],
        ["ask", "Ask Nagi panel"],
        ["notebook", "Notebook panel"],
      ] as const
    )
      .filter(([part]) => now[part] !== side)
      .map(([part, name]) =>
        command(`${part}-${side}`, `${name} on the ${side}`, () => save({ [part]: side })),
      ),
  );
  return [
    ...TAB_PLACES.filter((place) => place !== now.tabs).map((place) =>
      command(`tabs-${place}`, `Move tabs ${TO[place]}`, () =>
        save(moveTabs(arrangement(), place)),
      ),
    ),
    command("compact-tabs", now.compactTabs ? "Turn off compact tabs" : "Compact tabs", () =>
      save({ compactTabs: !now.compactTabs }),
    ),
    command("auto-hide", now.compact ? "Keep the sidebar open" : "Hide sidebar automatically", () =>
      save({ compact: !now.compact }),
    ),
    ...SIDEBAR_WIDTHS.map((width) =>
      command(`width-${width.value}`, `Sidebar width: ${width.label}`, () =>
        setSidebarWidth(width.value),
      ),
    ),
    ...sides,
    command("customize", "Customize layout", () => openSettings("layout")),
    command("reset", "Reset layout", resetLayout),
  ];
}
