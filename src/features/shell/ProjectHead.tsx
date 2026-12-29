import { Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { tabsOnly } from "../../lib/windows";
import { Icon, openMenu } from "../../ui";
import { INTERNET, lookOf, SpaceMark, spaceHere } from "../spaces";
import { placeItems, projectItems } from "./project-menu";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";

/**
 * The project on screen, in one line, with the way to the other ones of its mode. For where the
 * projects are not listed themselves.
 */
export function ProjectHead(props: {
  actions: ShellActions;
  onTrust: () => void;
  /** At the start of the tabs along the top, where it takes little room. */
  chip?: boolean;
}) {
  const own = () => {
    const here = workspace();
    return here && !isBrowsing(here) ? here : null;
  };
  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const space = spaceHere();
    if (!space) return;
    const project = own();
    openMenu(e.currentTarget, "Projects", [
      ...placeItems(space, props.actions),
      ...(project ? ["separator" as const, ...projectItems(project, props)] : []),
    ]);
  };
  return (
    <button
      type="button"
      class={props.chip ? "pj-chip" : "sb-project"}
      data-tint={own() ? lookOf(own()?.id ?? "").tint : undefined}
      aria-haspopup="menu"
      title={props.chip ? "The projects of this mode" : undefined}
      onClick={menu}
    >
      <Show when={own()}>{(project) => <SpaceMark space={lookOf(project().id)} />}</Show>
      <span class="sb-label" dir="auto">
        {own()?.name ?? "No project"}
      </span>
      <Icon name="down" size={14} />
    </button>
  );
}

/** The same beside tabs along the top. Browsing as usual has no projects to name. */
export function ProjectChip(props: { actions: ShellActions; onTrust: () => void }) {
  return (
    <Show when={!tabsOnly() && spaceHere() && spaceHere()?.id !== INTERNET}>
      <ProjectHead chip actions={props.actions} onTrust={props.onTrust} />
    </Show>
  );
}
