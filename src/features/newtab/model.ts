/**
 * The layout on screen and every change to it. While something is being dragged or
 * slid, the change is only shown; it is saved when the person lets go.
 */
import { batch, createSignal } from "solid-js";
import { settings } from "../../lib/app-state";
import {
  type Backdrop,
  NEW_TAB,
  type NewTabLayout,
  type Widget,
  type WidgetKind,
} from "../../lib/prefs/newtab";
import { showToast } from "../../ui";
import { saveSection } from "../shell/data";
import { freeSpot, SIZES, settle } from "./grid";

export const TITLES: Record<WidgetKind, string> = {
  clock: "Clock",
  search: "Search",
  sites: "Favourite sites",
  calendar: "Calendar",
  weather: "Weather",
  notes: "Quick note",
  tasks: "Tasks",
  notebooks: "Recent notebooks",
  projects: "Recent projects",
  agents: "Coding agents",
  bookmarks: "Bookmarks",
  timer: "Focus timer",
  closed: "Recently closed",
};

const [draft, setDraft] = createSignal<NewTabLayout | null>(null);

export const prefs = () => settings()?.newTab ?? NEW_TAB;
export const layout = (): NewTabLayout => draft() ?? prefs().current;
export const widgets = (): Widget[] => settle(layout().widgets);
export const widgetOf = (kind: WidgetKind): Widget | undefined =>
  layout().widgets.find((w) => w.kind === kind);

/** Shows a change without saving it. */
export function preview(change: Partial<NewTabLayout>): void {
  setDraft({ ...layout(), ...change });
}

export function dropPreview(): void {
  setDraft(null);
}

export function commit(change: Partial<NewTabLayout> = {}): Promise<unknown> {
  const next = { ...layout(), ...change };
  let saved: Promise<unknown> = Promise.resolve();
  batch(() => {
    saved = saveSection("newTab", { current: next });
    setDraft(null);
  });
  return saved;
}

const patched = (id: string, patch: Partial<Widget>) =>
  layout().widgets.map((w) => (w.id === id ? { ...w, ...patch } : w));

export const change = (id: string, patch: Partial<Widget>) =>
  commit({ widgets: patched(id, patch) });
export const showChange = (id: string, patch: Partial<Widget>) =>
  preview({ widgets: patched(id, patch) });

const options = (id: string, patch: Record<string, unknown>) => ({
  options: { ...layout().widgets.find((w) => w.id === id)?.options, ...patch },
});
export const setOptions = (id: string, patch: Record<string, unknown>) =>
  change(id, options(id, patch));
export const showOptions = (id: string, patch: Record<string, unknown>) =>
  showChange(id, options(id, patch));

export function addWidget(kind: WidgetKind): string {
  const known = widgetOf(kind);
  if (known) return known.id;
  const id = crypto.randomUUID();
  const size = SIZES[kind].start;
  const added: Widget = { id, kind, ...freeSpot(widgets(), size), ...size, fill: 0, options: {} };
  void commit({ widgets: [...widgets(), added] });
  return id;
}

export function removeWidget(id: string): void {
  const before = widgets();
  const gone = before.find((w) => w.id === id);
  if (!gone) return;
  const layoutId = layout().id;
  void commit({ widgets: before.filter((w) => w.id !== id) });
  showToast(`Removed ${TITLES[gone.kind]}`, {
    action: {
      label: "Undo",
      run: () => {
        // Another layout may have been loaded since.
        if (layout().id !== layoutId || widgetOf(gone.kind)) return;
        void commit({ widgets: settle([...widgets(), gone], gone.id) });
      },
    },
  });
}

export const setBackdrop = (patch: Partial<Backdrop>) =>
  commit({ backdrop: { ...layout().backdrop, ...patch } });
export const showBackdrop = (patch: Partial<Backdrop>) =>
  preview({ backdrop: { ...layout().backdrop, ...patch } });

/* Saved layouts ------------------------------------------------------ */

const keepLayouts = (saved: NewTabLayout[]) => saveSection("newTab", { saved });

/** Saves what is on screen under a name. A layout of the same name is replaced. */
export function saveLayout(name: string): void {
  const title = name.trim().slice(0, 60);
  if (!title) return;
  const known = prefs().saved.find((l) => l.name === title);
  const copy = { ...layout(), id: known?.id ?? crypto.randomUUID(), name: title };
  void keepLayouts(
    known ? prefs().saved.map((l) => (l.id === copy.id ? copy : l)) : [...prefs().saved, copy],
  );
  void commit({ id: copy.id, name: title });
}

export function renameLayout(id: string, name: string): void {
  const title = name.trim().slice(0, 60);
  if (!title) return;
  void keepLayouts(prefs().saved.map((l) => (l.id === id ? { ...l, name: title } : l)));
  if (layout().id === id) void commit({ name: title });
}

export function loadLayout(id: string): void {
  const found = prefs().saved.find((l) => l.id === id);
  if (!found) return;
  const before = layout();
  void commit(structuredClone(found));
  showToast(`Loaded ${found.name}`, {
    action: { label: "Undo", run: () => void commit(before) },
  });
}

export function deleteLayout(id: string): void {
  const before = prefs().saved;
  const gone = before.find((l) => l.id === id);
  if (!gone) return;
  void keepLayouts(before.filter((l) => l.id !== id));
  showToast(`Deleted ${gone.name}`, {
    action: { label: "Undo", run: () => void keepLayouts(before) },
  });
}

/** Back to the clock, the search field and the sites. Saved layouts stay. */
export function resetLayout(): void {
  const before = layout();
  void commit(structuredClone(NEW_TAB.current));
  showToast("Reset the new tab page", {
    action: { label: "Undo", run: () => void commit(before) },
  });
}
