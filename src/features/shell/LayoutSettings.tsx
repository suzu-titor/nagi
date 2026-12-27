import { For, Show } from "solid-js";
import { session } from "../../lib/app-state";
import {
  type Frame,
  moveTabs,
  sidebarSide,
  TOOLBAR_ITEMS,
  type ToolbarItem,
} from "../../lib/prefs/frame";
import { Button } from "../../ui";
import { managerName } from "../passwords/manager";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { saveSection } from "./data";
import { LayoutPreview } from "./LayoutPreview";
import { resetLayout, SIDEBAR_WIDTHS, setSidebarWidth } from "./layout-menu";
import { arrangement } from "./view";

const BUTTONS: Record<ToolbarItem, string> = {
  bookmark: "Bookmark button",
  split: "Split view button",
  notebook: "Notebook button",
  ask: "Ask Nagi button",
};

const SIDE_OPTIONS = [
  { value: "left", label: "On the left" },
  { value: "right", label: "On the right" },
] as const;

/** How the window is arranged. */
export function LayoutSettings() {
  const save = (patch: Partial<Frame>) => void saveSection("frame", patch);
  const show = (item: ToolbarItem, on: boolean) =>
    save({
      toolbar: TOOLBAR_ITEMS.filter((t) => (t === item ? on : arrangement().toolbar.includes(t))),
    });
  const rail = () => session.panels[session.layout].rail;
  /** The three ready widths, and the one the splitter set if it is none of them. */
  const widths = () =>
    SIDEBAR_WIDTHS.some((w) => w.value === rail())
      ? SIDEBAR_WIDTHS
      : [...SIDEBAR_WIDTHS, { value: rail(), label: `${Math.round(rail())} pixels` }];
  return (
    <>
      <LayoutPreview frame={arrangement()} />
      <Group title="Tabs and sidebar">
        <Choice
          label="Tabs"
          also="vertical horizontal tab bar strip move side"
          value={arrangement().tabs}
          options={[
            { value: "left", label: "On the left" },
            { value: "top", label: "Along the top" },
            { value: "right", label: "On the right" },
          ]}
          set={(tabs) => save(moveTabs(arrangement(), tabs))}
        />
        {/* With the tabs at a side, the sidebar is where they are. */}
        <Show when={arrangement().tabs === "top"}>
          <Choice
            label="Sidebar"
            also="side panel position left right"
            value={sidebarSide(arrangement())}
            options={SIDE_OPTIONS}
            set={(sidebar) => save({ sidebar })}
          />
        </Show>
        <Choice
          label="Sidebar width"
          also="narrow wide resize"
          note="Drag the bar beside the sidebar for any other width."
          value={rail()}
          options={widths()}
          set={setSidebarWidth}
        />
        <Toggle
          label="Compact tabs"
          note="Shorter tabs. Along the top, they become icons when there are many."
          also="small dense rows"
          on={arrangement().compactTabs}
          set={(compactTabs) => save({ compactTabs })}
        />
        <Toggle
          label="Hide sidebar automatically"
          note="It comes back when the pointer reaches its edge of the window, or with the sidebar button."
          also="compact mode autohide"
          on={arrangement().compact}
          set={(compact) => save({ compact })}
        />
      </Group>
      <Group
        title="Panels"
        note="Ask Nagi and the notebook can be open together when they are on different sides."
      >
        <Choice
          label="App rail"
          also="application apps position left right"
          value={arrangement().apps}
          options={SIDE_OPTIONS}
          set={(apps) => save({ apps })}
        />
        <Choice
          label="Ask Nagi panel"
          also="assistant AI chat position left right"
          value={arrangement().ask}
          options={SIDE_OPTIONS}
          set={(ask) => save({ ask })}
        />
        <Choice
          label="Notebook panel"
          also="notes position left right"
          value={arrangement().notebook}
          options={SIDE_OPTIONS}
          set={(notebook) => save({ notebook })}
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
        <Toggle
          label="Sticky note button"
          also="toolbar sticky notes customise hide show"
          on={arrangement().note}
          set={(note) => save({ note })}
        />
        <Show when={managerName()}>
          {(name) => (
            <Toggle
              label={`${name()} button`}
              also="toolbar password manager extension hide show"
              on={arrangement().manager}
              set={(manager) => save({ manager })}
            />
          )}
        </Show>
        <Row label="Reset layout" also="default arrangement" note="Puts everything above back.">
          <Button onClick={resetLayout}>Reset</Button>
        </Row>
      </Group>
    </>
  );
}
