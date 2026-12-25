import { createEffect, on, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import type { Writing } from "../../lib/prefs/use";
import { Choice, Group } from "../settings/parts";
import { saveSection } from "../shell/data";
import { isBrowsing } from "../shell/workspaces";
import { loadedProject, loadNotebooks, nameOf, notebooks, tell } from "./pages";
import { writing } from "./writing";

const FONTS = [
  { value: "sans", label: "Same as the reading font" },
  { value: "serif", label: "Newsreader" },
] as const;
const WIDTHS = [
  { value: "narrow", label: "Narrow" },
  { value: "regular", label: "Regular" },
  { value: "wide", label: "Wide" },
] as const;
const CITATIONS = [
  { value: "numbers", label: "Numbers" },
  { value: "titles", label: "Titles" },
] as const;
const EXPORTS = [
  { value: "footnotes", label: "As footnotes" },
  { value: "list", label: "As a list at the end" },
  { value: "none", label: "Leave them out" },
] as const;

/** Research and notebooks, in Settings. */
export function WritingSettings() {
  createEffect(
    on(
      () => workspace()?.id,
      (id) => {
        if (!id || loadedProject() === id) return;
        void loadNotebooks(id).catch((cause) => tell(cause, "The notebooks could not be loaded."));
      },
    ),
  );
  const set = (patch: Partial<Writing>) => void saveSection("writing", patch);
  const setDefault = (project: string, notebook: string) => {
    const { [project]: _, ...others } = writing().defaultNotebooks;
    set({ defaultNotebooks: notebook ? { ...others, [project]: notebook } : others });
  };
  /** A notebook that was deleted counts as no choice, as it does when a page is saved. */
  const chosen = (project: string) => {
    const id = writing().defaultNotebooks[project];
    return notebooks.some((b) => b.id === id) ? (id as string) : "";
  };
  const where = (project: Workspace) =>
    isBrowsing(project) ? "while no project is open" : `in ${project.name}`;

  return (
    <>
      <Show when={workspace()}>
        {(project) => (
          <Group title="Saving">
            <Choice
              label="Default notebook"
              note={`Where passages and answers you save go ${where(project())}. An open research project uses its own notebook.`}
              also="save to notebook keep passage"
              value={chosen(project().id)}
              options={[
                { value: "", label: "The one that is open" },
                ...(loadedProject() === project().id
                  ? notebooks.map((b) => ({ value: b.id, label: nameOf(b) }))
                  : []),
              ]}
              set={(id) => setDefault(project().id, id)}
            />
          </Group>
        )}
      </Show>
      <Group title="Pages">
        <Choice
          label="Notebook font"
          note="For notebook pages only. Newsreader is a book face, set a size larger."
          also="typeface serif sans editor writing"
          value={writing().font}
          options={FONTS}
          set={(font) => set({ font })}
        />
        <Choice
          label="Line width"
          also="column editor writing"
          value={writing().width}
          options={WIDTHS}
          set={(width) => set({ width })}
        />
      </Group>
      <Group title="Sources">
        <Choice
          label="Citations"
          note="Shown in the text of a page. The pages themselves stay the same."
          also="footnotes references"
          value={writing().citations}
          options={CITATIONS}
          set={(citations) => set({ citations })}
        />
        <Choice
          label="Sources in exported pages"
          also="markdown export footnotes references"
          value={writing().exportSources}
          options={EXPORTS}
          set={(exportSources) => set({ exportSources })}
        />
      </Group>
    </>
  );
}
