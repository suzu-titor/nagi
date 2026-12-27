import { Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { openMenu } from "../../ui";
import { projects } from "./handing";
import { shell } from "./page";
import { draft, focusComposer, newThread, patchDraft } from "./state";
import { isUpload } from "./uploads";

/** The words over a new message. The project in them is a button that changes it. */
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
    ]);
  const button = (name: string) => (
    <button type="button" aria-haspopup="menu" title="Choose another project" onClick={choose}>
      {name}
    </button>
  );
  return (
    <h2 class="bc-start">
      <Show when={here()} fallback={<>Build in {button("a project of yours")}</>}>
        {(p) => <>What should we build in {button(p().name)}?</>}
      </Show>
    </h2>
  );
}
