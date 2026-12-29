import { For } from "solid-js";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { attempt, pickFolder } from "../shell/data";
import {
  INTERNET,
  iconOf,
  projectsOf,
  putProject,
  setEditing,
  setRemoving,
  spaceOf,
  spaces,
} from "./state";
import "./spaces.css";

/** What can be done to a space, wherever its menu is. */
export function changeItems(space: Space, add: (project: Workspace) => void): MenuItem[] {
  return [
    ...(space.id === INTERNET
      ? []
      : [
          {
            label: "Add a project…",
            icon: "folder" as const,
            onSelect: () => void pickFolder(space).then((p) => p && add(p)),
          },
        ]),
    { label: "Name and look…", icon: "edit", onSelect: () => setEditing(space) },
    ...(space.id === INTERNET || space.id === "work"
      ? []
      : [
          "separator" as const,
          {
            label: "Remove space…",
            icon: "trash" as const,
            danger: true,
            onSelect: () => setRemoving(space),
          },
        ]),
  ];
}

/** Which space a project is in. */
export const moveItem = (project: Workspace): MenuItem => ({
  label: "Move to space",
  icon: "layers",
  items: spaces()
    .filter((s) => s.id !== INTERNET)
    .map((s) => ({
      label: s.name,
      icon: iconOf(s),
      checked: spaceOf(project)?.id === s.id,
      onSelect: () =>
        void attempt(`Couldn't move ${project.name}`, async () => {
          if (spaceOf(project)?.id === s.id) return;
          await putProject(project, s);
          showToast(`${project.name} is now in ${s.name}`);
        }),
    })),
});

export function SpaceMark(props: { space: Space; size?: number }) {
  return (
    <span class="sp-mark" data-tint={props.space.tint} aria-hidden="true">
      <Icon name={iconOf(props.space)} size={props.size ?? 14} />
    </span>
  );
}

const inside = (space: Space) => {
  if (space.id === INTERNET) return "Just browsing";
  const count = projectsOf(space).length;
  return count === 0 ? "No projects yet" : count === 1 ? "1 project" : `${count} projects`;
};

/** The places to go from the start screen, one press each. */
export function SpaceTiles(props: {
  busy: boolean;
  onOpen: (space: Space) => void;
  onProject: (project: Workspace) => void;
}) {
  const menu = (at: MouseEvent, space: Space) =>
    openMenu(at, space.name, [
      { label: "Open", icon: iconOf(space), onSelect: () => props.onOpen(space) },
      ...changeItems(space, props.onProject),
    ]);
  return (
    <ul class="sp-tiles" aria-label="Spaces">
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
                {inside(space)}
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
          aria-label="New space"
          onClick={() => setEditing("new")}
        >
          <Icon name="plus" size={20} />
          <span class="sp-name">New space</span>
          <span class="sp-inside">For anything you like</span>
        </button>
      </li>
    </ul>
  );
}
