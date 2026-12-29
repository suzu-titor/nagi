import { Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import { Icon, IconButton, openMenu } from "../../ui";
import {
  changeItems,
  HomeProjects,
  homeOf,
  iconOf,
  moveItem,
  projectsOf,
  SpaceMark,
  setEditing,
  spaceOf,
  spaces,
} from "../spaces";
import {
  attempt,
  isSampleWorkspace,
  openSample,
  pickFolder,
  removeSample,
  setTrusted,
} from "./data";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";
import { inYouTime, toggleYouTime } from "./you-time";

const MOST = 8;

/**
 * The top of a rail: the name of the project or space, with the way to every other one. A
 * space without a project open says what is kept, and offers its projects.
 */
export function ProjectHead(props: {
  actions: ShellActions;
  onTrust: () => void;
  onOpenProject: () => void;
}) {
  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const here = workspace();
    if (!here) return;
    const go = (target = here) =>
      void attempt(`Couldn't open ${target.name}`, () => props.actions.openWorkspace(target));
    const space = spaceOf(here);
    const enter = (to: Space) =>
      void attempt(`Couldn't open ${to.name}`, async () =>
        props.actions.openWorkspace(await homeOf(to)),
      );
    const projects = space ? projectsOf(space).filter((w) => w.id !== here.id) : [];
    openMenu(e.currentTarget, "Go to", [
      ...(space && (here.path || projects.length > 0)
        ? [
            { heading: space.name },
            ...(here.path
              ? [
                  {
                    label: "No project",
                    icon: iconOf(space),
                    onSelect: () => enter(space),
                  },
                ]
              : []),
            ...projects
              .slice(0, MOST)
              .map((w) => ({ label: w.name, icon: "folder" as const, onSelect: () => go(w) })),
            "separator" as const,
          ]
        : []),
      { heading: "Spaces" },
      ...spaces()
        .filter((s) => s.id !== space?.id)
        .map((s) => ({ label: s.name, icon: iconOf(s), onSelect: () => enter(s) })),
      { label: "New space…", icon: "plus", onSelect: () => setEditing("new") },
      "separator",
      ...(space && !here.path
        ? changeItems(space, go)
        : [
            {
              label: "Add a project…",
              icon: "folder" as const,
              onSelect: async () => {
                const picked = await pickFolder();
                if (picked) go(picked);
              },
            },
            moveItem(here),
          ]),
      ...(!isSampleWorkspace(here)
        ? [
            {
              label: "Try a sample project",
              icon: "research" as const,
              onSelect: () => void openSample(props.actions),
            },
          ]
        : []),
      ...(here.path
        ? [
            here.trusted
              ? {
                  label: "Stop trusting this project",
                  icon: "shield" as const,
                  onSelect: () => void setTrusted(here, false),
                }
              : {
                  label: "Trust this project…",
                  icon: "shield" as const,
                  onSelect: () => props.onTrust(),
                },
          ]
        : []),
      ...(isSampleWorkspace(here)
        ? [
            {
              label: "Remove sample project",
              icon: "trash" as const,
              danger: true,
              onSelect: () => void removeSample(here, () => props.actions.closeWorkspace()),
            },
          ]
        : []),
      {
        label: isBrowsing(here) ? "Go to the start screen" : "Close project",
        icon: "home",
        onSelect: () =>
          void attempt("Couldn't close the project", () => props.actions.closeWorkspace()),
      },
    ]);
  };

  return (
    <>
      <div class="sb-top">
        <Show when={!inYouTime()} fallback={<h2 class="sb-project">You Time</h2>}>
          <button type="button" class="sb-project" aria-haspopup="menu" onClick={menu}>
            <Show when={spaceOf(workspace())}>{(space) => <SpaceMark space={space()} />}</Show>
            <span class="sb-label" dir="auto">
              {workspace()?.name}
            </span>
            <Icon name="down" size={14} />
          </button>
        </Show>
        <Show when={session.layout === "browse"}>
          <IconButton
            icon="calm"
            label={inYouTime() ? "Leave You Time" : "You Time"}
            pressed={inYouTime()}
            onClick={() => void toggleYouTime(props.actions)}
          />
        </Show>
      </div>
      <Show when={isBrowsing(workspace()) && !inYouTime()}>
        <HomeProjects
          onAdd={() => props.onOpenProject()}
          onOpen={(project) =>
            void attempt(`Couldn't open ${project.name}`, () =>
              props.actions.openWorkspace(project),
            )
          }
        />
      </Show>
    </>
  );
}
