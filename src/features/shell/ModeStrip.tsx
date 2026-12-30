/**
 * The modes along the top of the sidebar. The one that is open spells out its name and has the
 * menu for it; the others are one press away.
 */
import { createMemo, For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import { isMain } from "../../lib/windows";
import { Icon, IconButton, type MenuItem, openMenu } from "../../ui";
import {
  addProject,
  changeItems,
  INTERNET,
  iconOf,
  setEditing,
  spaceHere,
  spaces,
} from "../spaces";
import { inShort, mostPressing, workInMode } from "./at-work";
import { attempt } from "./data";
import { useSize } from "./parts";
import { target } from "./places";
import { keysOf, type ShortcutId } from "./shortcuts";
import { useStripMotion } from "./strip-motion";
import type { ShellActions } from "./types";
import { enterMode } from "./way-back";

/** The room each of the others needs with the space before it. */
const MARK = 30;
/** What the open mode takes for its icon, its name and the arrow. A long name is cut short. */
const named = (name = "") => Math.min(120, 50 + 7 * name.length);

/** In the order they stand in, the keys that open a mode. */
const keysFor = (space: Space) => {
  const at = spaces().findIndex((s) => s.id === space.id);
  return at >= 0 && at < 9 ? keysOf(`mode${at + 1}` as ShortcutId) : undefined;
};

export function ModeStrip(props: { actions: ShellActions }) {
  let root!: HTMLElement;
  const size = useSize(() => root);
  const here = () => spaceHere();
  const others = () => spaces().filter((s) => s.id !== here()?.id);
  /** What there is room for. The rest is in the menu at the end. */
  const shown = createMemo(() => {
    const room = Math.max(1, Math.floor((size().width - named(here()?.name) - MARK) / MARK));
    const near = new Set(
      others()
        .slice(0, room)
        .map((s) => s.id),
    );
    return spaces().filter((s) => s.id === here()?.id || near.has(s.id));
  });
  const rest = () => spaces().filter((s) => !shown().includes(s));
  useStripMotion(
    () => root,
    createMemo(() => [here()?.id, ...spaces().map((s) => s.id)].join(" ")),
  );

  const menu = (at: HTMLElement | MouseEvent, space: Space) => {
    const open = space.id === here()?.id;
    openMenu(at, space.name, [
      ...(open
        ? []
        : [
            {
              label: `Go to ${space.name}`,
              icon: iconOf(space),
              hint: keysFor(space),
              onSelect: () => void enterMode(space, props.actions),
            },
          ]),
      ...changeItems(space, props.actions),
      ...(isMain()
        ? [
            "separator" as const,
            {
              label: "Go to the start screen",
              icon: "home" as const,
              onSelect: () =>
                void attempt("Couldn't go to the start screen", () =>
                  props.actions.closeWorkspace(),
                ),
            },
          ]
        : []),
    ]);
  };
  const more = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const space = here();
    const items: MenuItem[] = [
      ...rest().map((s) => ({
        label: s.name,
        icon: iconOf(s),
        hint: keysFor(s),
        onSelect: () => void enterMode(s, props.actions),
      })),
      ...(rest().length ? ["separator" as const] : []),
      ...(space && space.id !== INTERNET
        ? [
            {
              label: "Add a project…",
              icon: "folderPlus" as const,
              onSelect: () => void addProject(space, props.actions),
            },
          ]
        : []),
      { label: "New mode…", icon: "plus", onSelect: () => setEditing("new") },
    ];
    openMenu(e.currentTarget, rest().length ? "More modes" : "Add", items, "end");
  };

  const walk = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!by || e.altKey || e.ctrlKey) return;
    const marks = [...root.querySelectorAll<HTMLElement>("[data-mode-name]")];
    const next = marks[marks.indexOf(document.activeElement as HTMLElement) + by];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <nav ref={root} class="mo" aria-label="Modes">
      <For each={shown().map((s) => s.id)}>
        {(id) => {
          const space = () => spaces().find((s) => s.id === id);
          return (
            <Show when={space()}>
              {(s) => (
                <Mark
                  space={s()}
                  open={here()?.id === id}
                  onOpen={(at) =>
                    here()?.id === id && workspace()
                      ? menu(at, s())
                      : void enterMode(s(), props.actions)
                  }
                  onMenu={(at) => menu(at, s())}
                  onKey={walk}
                />
              )}
            </Show>
          );
        }}
      </For>
      <IconButton
        icon={rest().length ? "more" : "plus"}
        size={15}
        class="mo-more"
        label={rest().length ? "More modes" : "Add a mode or project"}
        aria-haspopup="menu"
        onClick={more}
      />
    </nav>
  );
}

function Mark(props: {
  space: Space;
  open: boolean;
  onOpen: (at: HTMLElement) => void;
  onMenu: (at: MouseEvent) => void;
  onKey: (e: KeyboardEvent) => void;
}) {
  /** What the open mode does is said beside its projects. */
  const work = createMemo(() => (props.open ? null : workInMode(props.space.id)));
  const pressing = () => {
    const all = work();
    return all ? mostPressing(all) : undefined;
  };
  const says = () => {
    const all = work();
    return all && pressing() ? `, ${inShort(all)}` : "";
  };
  const keys = () => keysFor(props.space);
  return (
    <button
      type="button"
      class="mo-mark"
      data-tint={props.space.tint}
      data-mode={props.space.id === INTERNET ? undefined : props.space.id}
      data-mode-name={props.space.name}
      data-over={target() === props.space.id ? "" : undefined}
      aria-current={props.open ? "true" : undefined}
      aria-haspopup={props.open ? "menu" : undefined}
      aria-label={`${props.space.name}${says()}`}
      title={
        props.open
          ? `${props.space.name}: projects and look`
          : `${props.space.name}${says()}${keys() ? ` (${keys()})` : ""}`
      }
      tabIndex={props.open ? 0 : -1}
      onClick={(e) => props.onOpen(e.currentTarget)}
      onContextMenu={(e) => props.onMenu(e)}
      onKeyDown={(e) => props.onKey(e)}
    >
      <Icon name={iconOf(props.space)} size={15} />
      <Show when={props.open}>
        <span class="mo-name" dir="auto">
          {props.space.name}
        </span>
        <Icon name="down" size={12} />
      </Show>
      <Show when={pressing()}>{(key) => <span class="mo-dot" data-kind={key()} />}</Show>
    </button>
  );
}
