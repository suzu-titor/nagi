import { For } from "solid-js";
import type { Space } from "../../lib/commands/spaces";
import { Icon, IconButton, openMenu } from "../../ui";
import { changeItems, type Opens } from "./manage";
import { countIn, iconOf, setEditing, spaces } from "./state";
import "./spaces.css";

/** The sign of a mode or a project. */
export function SpaceMark(props: { space: Pick<Space, "icon" | "tint">; size?: number }) {
  return (
    <span class="sp-mark" data-tint={props.space.tint} aria-hidden="true">
      <Icon name={iconOf(props.space)} size={props.size ?? 14} />
    </span>
  );
}

/** The places to go from the start screen, one press each. */
export function SpaceTiles(props: {
  busy: boolean;
  onOpen: (space: Space) => void;
  actions: Opens;
}) {
  const menu = (at: MouseEvent, space: Space) =>
    openMenu(at, space.name, [
      { label: "Open", icon: iconOf(space), onSelect: () => props.onOpen(space) },
      ...changeItems(space, props.actions),
    ]);
  return (
    <ul class="sp-tiles" aria-label="Modes">
      <For each={spaces()}>
        {(space) => (
          <li class="sp-tile" data-tint={space.tint}>
            <button
              type="button"
              class="sp-open"
              aria-label={space.name}
              aria-describedby={`sp-${space.id}`}
              disabled={props.busy}
              onClick={() => props.onOpen(space)}
              onContextMenu={(e) => menu(e, space)}
            >
              <Icon name={iconOf(space)} size={20} />
              <span class="sp-name" dir="auto">
                {space.name}
              </span>
              <span id={`sp-${space.id}`} class="sp-inside">
                {countIn(space)}
              </span>
            </button>
            <IconButton
              icon="more"
              label={`More for ${space.name}`}
              aria-haspopup="menu"
              onClick={(e) => menu(e, space)}
            />
          </li>
        )}
      </For>
      <li class="sp-tile" data-new="">
        <button
          type="button"
          class="sp-open"
          aria-label="New mode"
          onClick={() => setEditing("new")}
        >
          <Icon name="plus" size={20} />
          <span class="sp-name">New mode</span>
          <span class="sp-inside">For anything you like</span>
        </button>
      </li>
    </ul>
  );
}
