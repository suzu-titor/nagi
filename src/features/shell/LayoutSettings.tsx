import { For } from "solid-js";
import { type Frame, TOOLBAR_ITEMS, type ToolbarItem } from "../../lib/prefs/frame";
import { Choice, Group, Toggle } from "../settings/parts";
import { saveSection } from "./data";
import { arrangement } from "./view";

const BUTTONS: Record<ToolbarItem, string> = {
  bookmark: "Bookmark button",
  split: "Split view button",
  notebook: "Notebook button",
  ask: "Ask Nagi button",
};

/** How the window is arranged. */
export function LayoutSettings() {
  const save = (patch: Partial<Frame>) => void saveSection("frame", patch);
  const show = (item: ToolbarItem, on: boolean) =>
    save({
      toolbar: TOOLBAR_ITEMS.filter((t) => (t === item ? on : arrangement().toolbar.includes(t))),
    });
  return (
    <>
      <Group title="Window">
        <Choice
          label="Tabs"
          also="vertical horizontal tab bar strip"
          value={arrangement().tabs}
          options={[
            { value: "side", label: "In the sidebar" },
            { value: "top", label: "Along the top" },
          ]}
          set={(tabs) => save({ tabs })}
        />
        <Choice
          label="Sidebar"
          also="side panel position left right"
          value={arrangement().sidebar}
          options={[
            { value: "left", label: "On the left" },
            { value: "right", label: "On the right" },
          ]}
          set={(sidebar) => save({ sidebar })}
        />
        <Toggle
          label="Compact mode"
          note="Hides the sidebar until the pointer reaches its edge of the window, or you use the sidebar button."
          also="hide sidebar autohide"
          on={arrangement().compact}
          set={(compact) => save({ compact })}
        />
        <Choice
          label="Split view"
          also="columns rows side by side stacked"
          value={arrangement().split}
          options={[
            { value: "columns", label: "Side by side" },
            { value: "rows", label: "One above the other" },
          ]}
          set={(split) => save({ split })}
        />
      </Group>
      <Group title="Toolbar buttons">
        <For each={TOOLBAR_ITEMS}>
          {(item) => (
            <Toggle
              label={BUTTONS[item]}
              also="toolbar customise hide show"
              on={arrangement().toolbar.includes(item)}
              set={(on) => show(item, on)}
            />
          )}
        </For>
      </Group>
    </>
  );
}
