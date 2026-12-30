import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import type { Space } from "../../../lib/commands/spaces";
import type { Notebook, Workspace } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { Button, Dialog, Icon, Segmented } from "../../../ui";
import { nameOf, transferNotebook } from "../pages";

interface Group {
  space: string;
  projects: Workspace[];
}

/** Moves or copies a notebook (with its pages, sources and research) to another project's bag. */
export function TransferDialog(props: {
  book: Notebook;
  initialMode: "move" | "copy";
  onClose: () => void;
  onDone?: () => void;
}) {
  const [mode, setMode] = createSignal<"move" | "copy">(props.initialMode);
  const [query, setQuery] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  const [targets] = createResource(async () => {
    const [allWorkspaces, spaces] = await Promise.all([
      call("workspace_list"),
      call("space_list").catch((): Space[] => []),
    ]);
    return { allWorkspaces, spaces };
  });

  const groups = createMemo<Group[]>(() => {
    const data = targets();
    if (!data) return [];
    const { allWorkspaces } = data;
    const spaces = data.spaces.filter((s) => s.archivedAt === null && s.removedAt === null);
    // What was put away is not offered.
    const away = new Set([
      ...data.spaces.filter((s) => !spaces.includes(s)).map((s) => s.homeId),
      ...data.spaces.flatMap((s) =>
        s.projects.filter((p) => p.archivedAt !== null || s.archivedAt !== null).map((p) => p.id),
      ),
    ]);
    const needle = query().trim().toLowerCase();
    const candidates = allWorkspaces.filter((w) => {
      if (mode() === "move" && w.id === props.book.workspaceId) return false;
      if (away.has(w.id)) return false;
      if (!needle) return true;
      return w.name.toLowerCase().includes(needle);
    });
    if (spaces.length === 0) {
      return candidates.length ? [{ space: "Projects", projects: candidates }] : [];
    }
    const placed = new Set<string>();
    const out: Group[] = [];
    for (const space of spaces) {
      const ids = new Set([...space.projects.map((p) => p.id), space.homeId]);
      const list = candidates.filter((w) => ids.has(w.id));
      for (const w of list) placed.add(w.id);
      if (list.length > 0) out.push({ space: space.name, projects: list });
    }
    const rest = candidates.filter((w) => !placed.has(w.id));
    if (rest.length > 0) {
      const work = out.find((g) => g.space.toLowerCase() === "work");
      if (work) work.projects.push(...rest);
      else out.push({ space: "Other projects", projects: rest });
    }
    return out;
  });

  const pick = async (target: Workspace) => {
    if (busy()) return;
    setBusy(true);
    const ok = await transferNotebook(props.book, target.id, target.name, mode());
    setBusy(false);
    if (ok) {
      props.onDone?.();
      props.onClose();
    }
  };

  return (
    <Dialog
      open
      size="medium"
      title={mode() === "move" ? `Move “${nameOf(props.book)}”` : `Copy “${nameOf(props.book)}”`}
      onClose={props.onClose}
      footer={
        <Button kind="quiet" onClick={props.onClose}>
          Cancel
        </Button>
      }
    >
      <div class="bag-transfer">
        <Segmented
          label="Transfer action"
          value={mode()}
          options={[
            { value: "move", label: "Move" },
            { value: "copy", label: "Copy" },
          ]}
          onChange={setMode}
        />
        <p class="bag-transfer-note">
          {mode() === "move"
            ? "Moves this notebook with its pages, sources, highlights and research into another project's bag."
            : "Copies this notebook with its pages, sources, highlights and research into the chosen project's bag."}
        </p>
        <input
          class="ui-field"
          type="text"
          autofocus
          aria-label="Find a project"
          placeholder="Find a project"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <section class="bag-transfer-list" aria-label="Projects">
          <Show when={!targets.loading} fallback={<p class="rs-hint">Loading projects…</p>}>
            <For
              each={groups()}
              fallback={
                <p class="rs-hint">
                  {query()
                    ? "No project matches."
                    : mode() === "move"
                      ? "There are no other projects yet. Switch to Copy to duplicate it here."
                      : "No projects available."}
                </p>
              }
            >
              {(group) => (
                <section class="bag-transfer-group">
                  <h3>{group.space}</h3>
                  <ul class="rs-pick">
                    <For each={group.projects}>
                      {(project) => (
                        <li>
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() => void pick(project)}
                          >
                            <Icon name="folder" size={15} />
                            <span>
                              {project.name}
                              {project.id === props.book.workspaceId ? " (this project)" : ""}
                            </span>
                            <small>{mode() === "move" ? "Move here" : "Copy here"}</small>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              )}
            </For>
          </Show>
        </section>
      </div>
    </Dialog>
  );
}
