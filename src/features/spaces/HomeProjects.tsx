import { For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { Button, Icon } from "../../ui";
import { isInternet, projectsOf, spaceOf } from "./state";
import "./spaces.css";

const SHOWN = 5;

/** Under the name of a space without a project open: what is kept there, and its projects. */
export function HomeProjects(props: {
  /** Building needs a folder, and the list there has the projects already. */
  brief?: boolean;
  onOpen?: (project: Workspace) => void;
  onAdd: () => void;
}) {
  const projects = () => {
    const space = spaceOf(workspace());
    return space && !props.brief ? projectsOf(space).slice(0, SHOWN) : [];
  };
  return (
    <div class="sb-browsing">
      <Show
        when={isInternet(workspace())}
        fallback={
          <Show
            when={projects().length > 0}
            fallback={
              <p>
                {props.brief
                  ? "Building needs a project folder."
                  : "Tabs, notes and conversations stay here."}
              </p>
            }
          >
            <ul class="sp-projects" aria-label="Projects in this space">
              <For each={projects()}>
                {(project) => (
                  <li>
                    <button type="button" onClick={() => props.onOpen?.(project)}>
                      <Icon name="folder" size={14} />
                      <span class="sb-label" dir="auto">
                        {project.name}
                      </span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        }
      >
        <p>Conversations here are kept until Nagi closes.</p>
      </Show>
      <Button icon={projects().length > 0 ? "plus" : "folder"} onClick={() => props.onAdd()}>
        {isInternet(workspace()) ? "Open a project" : "Add a project"}
      </Button>
    </div>
  );
}
