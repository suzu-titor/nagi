import { Show } from "solid-js";
import { session, workspace, workspaces } from "../../lib/app-state";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { attempt, pickFolder, setTrusted } from "./data";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";
import { inYouTime, toggleYouTime } from "./you-time";

/** Other projects, most recently used first. Browsing is never one of them. */
export const otherProjects = () =>
  workspaces()
    .filter((w) => w.id !== workspace()?.id && !isBrowsing(w))
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
    .slice(0, 8);

/**
 * The top of a rail: the project's name with its menu. Browsing without a
 * project says what is kept, and offers a project.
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
    const others = otherProjects();
    openMenu(e.currentTarget, "Projects", [
      ...(others.length > 0
        ? [
            { heading: "Switch to" },
            ...others.map((w) => ({ label: w.name, onSelect: () => go(w) })),
            "separator" as const,
          ]
        : []),
      {
        label: "Open folder…",
        icon: "folder",
        onSelect: async () => {
          const picked = await pickFolder();
          if (picked) go(picked);
        },
      },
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
        <div class="sb-browsing">
          <p>Conversations here are kept until Nagi closes.</p>
          <Button icon="folder" onClick={() => props.onOpenProject()}>
            Open a project
          </Button>
        </div>
      </Show>
    </>
  );
}
