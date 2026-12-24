import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { FileEntry } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { openFile, openPath } from "./editor-state";

/** The project's files, loaded one folder at a time. */
export function FilesPane(props: { onOpen: () => void }) {
  const [folders, setFolders] = createStore<Record<string, FileEntry[]>>({});
  const [open, setOpen] = createStore<Record<string, boolean>>({});
  const [focused, setFocused] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  let tree!: HTMLDivElement;

  const load = async (path: string) => {
    const id = workspace()?.id;
    if (!id) return;
    try {
      const entries = await call("file_list", { workspaceId: id, path });
      if (workspace()?.id === id) setFolders(path, reconcile(entries, { key: "path" }));
      setError(null);
    } catch (e) {
      if (workspace()?.id === id) setError(e instanceof Error ? e.message : String(e));
    }
  };

  createEffect(
    on(
      () => workspace()?.id,
      () => {
        setFolders(reconcile({}));
        setOpen(reconcile({}));
        setFocused("");
        if (workspace()?.path) void load("");
      },
    ),
  );
  // Terminals and agents change files too, so refresh when the person returns.
  const refresh = () => {
    if (!workspace()?.path) return;
    for (const path of Object.keys(folders)) if (path === "" || open[path]) void load(path);
  };
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  const toggle = (path: string, next = !open[path]) => {
    setOpen(path, next);
    if (next) void load(path);
  };
  const activate = (e: FileEntry) => {
    if (e.kind === "directory") return toggle(e.path);
    openFile(e.path);
    props.onOpen();
  };

  const move = (event: KeyboardEvent, entry: FileEntry) => {
    const rows = [...tree.querySelectorAll<HTMLElement>("[role=treeitem]")];
    const at = rows.findIndex((r) => r.dataset.path === entry.path);
    const go = (row: HTMLElement | undefined) => row?.focus();
    const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")));
    const folder = entry.kind === "directory";
    const actions: Record<string, () => void> = {
      ArrowDown: () => go(rows[at + 1]),
      ArrowUp: () => go(rows[at - 1]),
      Home: () => go(rows[0]),
      End: () => go(rows.at(-1)),
      ArrowRight: () => folder && (open[entry.path] ? go(rows[at + 1]) : toggle(entry.path, true)),
      ArrowLeft: () =>
        folder && open[entry.path]
          ? toggle(entry.path, false)
          : go(rows.find((r) => r.dataset.path === parent)),
      Enter: () => activate(entry),
      " ": () => activate(entry),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  };

  const Level = (props: { path: string; depth: number }) => (
    <For each={folders[props.path]}>
      {(entry) => (
        <>
          <div
            role="treeitem"
            data-path={entry.path}
            aria-level={props.depth + 1}
            aria-expanded={entry.kind === "directory" ? !!open[entry.path] : undefined}
            aria-selected={openPath() === entry.path}
            tabIndex={
              focused() === entry.path || (!focused() && folders[""]?.[0] === entry) ? 0 : -1
            }
            class="build-file"
            style={{ "padding-left": `${10 + props.depth * 14}px` }}
            onFocus={() => setFocused(entry.path)}
            onClick={() => activate(entry)}
            onKeyDown={(e) => move(e, entry)}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true" class="build-caret">
              <Show when={entry.kind === "directory"}>
                <path d={open[entry.path] ? "M2.5 4.5 6 8l3.5-3.5" : "M4.5 2.5 8 6 4.5 9.5"} />
              </Show>
            </svg>
            <span>{entry.name}</span>
          </div>
          <Show when={open[entry.path]}>
            <Level path={entry.path} depth={props.depth + 1} />
          </Show>
        </>
      )}
    </For>
  );

  return (
    <Show
      when={workspace()?.path}
      fallback={<div class="build-empty">This workspace has no project folder.</div>}
    >
      <Show when={error()}>
        <p role="alert" class="build-notice">
          {error()}{" "}
          <button type="button" class="build-link" onClick={() => void load("")}>
            Try again
          </button>
        </p>
      </Show>
      <div ref={tree} role="tree" aria-label="Project files" class="build-tree">
        <Level path="" depth={0} />
      </div>
    </Show>
  );
}
