import { For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { Icon, Segmented } from "../../ui";
import { focusComposer, newThread, threadId } from "../conversation";
import type { ShellController } from "./controller";
import { attempt } from "./data";
import { LAYOUTS } from "./layouts";
import { goToLayout } from "./navigate";
import { otherProjects, ProjectHead } from "./ProjectHead";
import { ThreadList } from "./ThreadList";

/** Build's rail: a new conversation, this project's conversations, then other projects. */
export function BuildRail(props: { shell: ShellController; width: number | null }) {
  const start = () =>
    void attempt("Couldn't start a conversation", newThread).then(props.shell.askNagi);
  /** Someone working in Build expects to stay there in the next project. */
  const switchTo = (target: Workspace) =>
    void attempt(`Couldn't open ${target.name}`, async () => {
      await props.shell.actions.openWorkspace(target);
      goToLayout("build");
    });

  return (
    <nav
      id="nagi-rail"
      class="sb bw-rail"
      aria-label="Conversations"
      data-region="rail"
      style={props.width === null ? undefined : { width: `${props.width}px` }}
    >
      <button
        type="button"
        class="bw-new"
        aria-current={threadId() ? undefined : "page"}
        onClick={start}
      >
        <Icon name="plus" />
        New conversation
      </button>
      <ProjectHead
        actions={props.shell.actions}
        onTrust={props.shell.askTrust}
        onOpenProject={() => void props.shell.openFolder()}
      />

      <div class="sb-scroll">
        <ThreadList
          label={`Conversations in ${workspace()?.name ?? "this project"}`}
          onOpen={props.width === null ? focusComposer : undefined}
        />
        <Show when={otherProjects().length > 0}>
          <ul class="bw-projects" aria-label="Other projects">
            <For each={otherProjects()}>
              {(project) => (
                <li class="sb-row">
                  <button
                    type="button"
                    class="sb-row-main"
                    title={project.path ?? undefined}
                    onClick={() => switchTo(project)}
                  >
                    <Icon name="folder" />
                    <span class="sb-label">{project.name}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>

      <div class="sb-foot">
        <Segmented
          look="float"
          label="Layout"
          value="build"
          options={LAYOUTS.map(({ value, label }) => ({ value, label }))}
          onChange={goToLayout}
        />
      </div>
    </nav>
  );
}
