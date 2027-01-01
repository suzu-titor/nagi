import { Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { Button, openMenu } from "../../ui";
import { projects } from "./handing";
import { shell } from "./page";
import { draft, focusComposer, newThread, patchDraft } from "./state";
import { isUpload } from "./uploads";

/** The words over a new message. The project below them is a button that changes it. */
export function BuildStart() {
  const here = () => (workspace()?.path ? workspace() : undefined);
  const moveTo = async (project: NonNullable<ReturnType<typeof workspace>>) => {
    if (project.id === here()?.id) return focusComposer();
    // What was written is about the work, not about where it is done.
    const { text, attachments } = draft();
    const kept = JSON.parse(JSON.stringify(attachments)) as typeof attachments;
    patchDraft({ text: "", attachments: [] });
    await shell().openProject(project);
    if (workspace()?.id !== project.id) return patchDraft({ text, attachments: kept });
    await newThread();
    // Files and conversations named here belong to the other project.
    patchDraft({ text, attachments: kept.filter(isUpload) });
    focusComposer();
  };
  const choose = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, "Project", [
      ...projects().map((p) => ({
        label: p.name,
        icon: "folder" as const,
        checked: p.id === here()?.id,
        onSelect: () => void moveTo(p),
      })),
      ...(projects().length ? ["separator" as const] : []),
      { label: "Open a folder…", icon: "folderPlus", onSelect: () => shell().openFolder() },
      { label: "Try a sample project", icon: "research", onSelect: () => shell().openSample() },
    ]);
  const button = (name: string) => (
    <button type="button" aria-haspopup="menu" title="Choose another project" onClick={choose}>
      {name}
    </button>
  );
  return (
    <div class="bc-start-wrap">
      <h2 class="bc-start">
        <Show when={here()} fallback={<>Build in {button("a project of yours")}</>}>
          What should change?
        </Show>
      </h2>
      <Show when={here()}>{(p) => <p class="bc-start-in">in {button(p().name)}</p>}</Show>
      <Show when={!here()}>
        <div class="bc-start-actions">
          <Button icon="folderPlus" onClick={() => shell().openFolder()}>
            Open a folder
          </Button>
          <Button kind="quiet" icon="research" onClick={() => shell().openSample()}>
            Try a sample project
          </Button>
        </div>
      </Show>
    </div>
  );
}
