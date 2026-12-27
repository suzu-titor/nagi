import { For, Show } from "solid-js";
import type { BuildTool } from "../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu } from "../../ui";
import { keysOf } from "../shell/shortcuts";
import {
  activeToolTab,
  closeRightPanel,
  closeSplitTab,
  closeToolTab,
  frameOf,
  openToolTab,
  reopenToolTab,
  selectToolTab,
  splitToolTab,
  TOOLS,
  toggleMaximizePanel,
  toggleSplitWith,
  toolDef,
} from "../shell/tools";

/** Right panel tab bar: open tabs, + surface adder, split two tools side-by-side, maximize, close. */
export function ToolTabs(props: { changed: number }) {
  const f = () => frameOf();
  const active = () => activeToolTab();
  const split = () => splitToolTab();

  const openAddMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      ...TOOLS.map((t) => ({
        label: t.label,
        icon: t.icon,
        hint: t.key,
        onSelect: () => openToolTab(t.value, { fresh: t.value === "terminal" }),
      })),
      ...(active()
        ? [
            "separator" as const,
            { heading: "Open beside current" },
            ...TOOLS.filter((t) => t.value !== active()?.tool).map((t) => ({
              label: t.label,
              icon: t.icon,
              onSelect: () => toggleSplitWith(t.value),
            })),
          ]
        : []),
      ...(f().closed.length > 0
        ? [
            "separator" as const,
            {
              label: "Reopen closed tab",
              icon: "reload" as const,
              hint: keysOf("buildReopenTab"),
              onSelect: () => void reopenToolTab(),
            },
          ]
        : []),
    ];
    openMenu(e.currentTarget, "Open surface", items, "start");
  };

  const openSplitMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    if (split()) {
      closeSplitTab();
      return;
    }
    const items: MenuItem[] = TOOLS.filter((t) => t.value !== active()?.tool).map((t) => ({
      label: `Split with ${t.label}`,
      icon: t.icon,
      onSelect: () => toggleSplitWith(t.value),
    }));
    openMenu(e.currentTarget, "Split panel", items, "end");
  };

  return (
    <header class="bf-tabs-bar">
      <div class="bf-tabs" role="tablist" aria-label="Open tools">
        <For each={f().tabs}>
          {(tab) => {
            const def = toolDef(tab.tool);
            const isActive = () => active()?.id === tab.id;
            const isSplit = () => split()?.id === tab.id;
            return (
              <div
                class="bf-tab"
                data-active={isActive() ? "" : undefined}
                data-split={isSplit() ? "" : undefined}
              >
                <button
                  type="button"
                  role="tab"
                  class="bf-tab-btn"
                  aria-selected={isActive()}
                  onClick={() => selectToolTab(tab.id)}
                >
                  <Icon name={def?.icon ?? "file"} size={14} />
                  <span>{def?.label ?? tab.tool}</span>
                  <Show when={tab.tool === "changes" && props.changed > 0}>
                    <span class="bf-tab-count">{props.changed}</span>
                  </Show>
                </button>
                <button
                  type="button"
                  class="bf-tab-x"
                  aria-label={`Close ${def?.label ?? tab.tool}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeToolTab(tab.id);
                  }}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            );
          }}
        </For>
        <IconButton icon="plus" label="Open a surface" aria-haspopup="menu" onClick={openAddMenu} />
      </div>
      <div class="bf-tabs-end">
        <Show when={active()}>
          <IconButton
            icon="split"
            label={split() ? "Close split tool" : "Open a second tool beside this one"}
            aria-pressed={!!split()}
            onClick={openSplitMenu}
          />
        </Show>
        <IconButton
          icon="maximize"
          label={f().maximized ? "Restore panel" : "Maximize panel"}
          keys={keysOf("buildMaximize")}
          aria-pressed={f().maximized}
          onClick={toggleMaximizePanel}
        />
        <IconButton
          icon="close"
          label="Close right panel"
          keys={keysOf("buildPanel")}
          onClick={closeRightPanel}
        />
      </div>
    </header>
  );
}

/** Empty right panel surface picker with single-letter keys (B, T, F, D, E, P), as in T3. */
export function EmptySurfacePicker() {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
    if (!hit) return;
    e.preventDefault();
    openToolTab(hit.value as BuildTool);
  };

  return (
    <section class="bf-empty-picker" aria-label="Open a surface" onKeyDown={onKeyDown}>
      <div class="bf-empty-inner">
        <h2>Open a surface</h2>
        <div class="bf-surface-list">
          <For each={TOOLS}>
            {(tool) => (
              <button type="button" class="bf-surface-row" onClick={() => openToolTab(tool.value)}>
                <Icon name={tool.icon} size={15} />
                <span class="bf-surface-label">{tool.label}</span>
                <kbd class="bf-surface-key">{tool.key}</kbd>
              </button>
            )}
          </For>
        </div>
      </div>
    </section>
  );
}
