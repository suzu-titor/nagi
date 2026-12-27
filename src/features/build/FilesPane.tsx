import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { FileEntry } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Dialog, Icon, IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { threadId } from "../conversation";
import { openToolTab, setGoToFileOpen } from "../shell/tools";
import { closeFile, openFile, openPath } from "./editor-state";
import { projectChanged, reviewTick } from "./review-state";

type GitMark = "added" | "modified" | "deleted";

interface PendingInput {
  kind: "new-file" | "new-folder" | "rename";
  parent: string;
  target?: FileEntry;
  value: string;
}

function classifyGit(status: string): GitMark {
  if (status.includes("D")) return "deleted";
  if (status.includes("?") || status.includes("A")) return "added";
  return "modified";
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

/** The project's files, with create, rename, Recycle Bin delete, and Git status colours. */
export function FilesPane(props: { onOpen: () => void }) {
  const [folders, setFolders] = createStore<Record<string, FileEntry[]>>({});
  const [open, setOpen] = createStore<Record<string, boolean>>({});
  const [gitMarks, setGitMarks] = createStore<Record<string, GitMark>>({});
  const [focused, setFocused] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<PendingInput | null>(null);
  const [deleting, setDeleting] = createSignal<FileEntry | null>(null);
  let tree!: HTMLDivElement;
  let inlineInput: HTMLInputElement | undefined;

  const loadGit = async () => {
    const w = workspace();
    if (!w?.id || !w.path || !w.trusted) {
      setGitMarks(reconcile({}));
      return;
    }
    try {
      const status = await call("git_status", { workspaceId: w.id });
      if (workspace()?.id !== w.id) return;
      const next: Record<string, GitMark> = {};
      for (const f of status?.files ?? []) {
        const clean = f.path.replaceAll("\\", "/");
        const mark = classifyGit(f.status);
        next[clean] = mark;
        // Propagate status to parent directories so collapsed folders show edits too.
        let dir = parentDir(clean);
        while (dir) {
          if (!next[dir]) next[dir] = mark;
          dir = parentDir(dir);
        }
      }
      setGitMarks(reconcile(next));
    } catch {
      setGitMarks(reconcile({}));
    }
  };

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

  const refresh = () => {
    if (!workspace()?.path) return;
    for (const path of Object.keys(folders)) if (path === "" || open[path]) void load(path);
    void loadGit();
  };

  createEffect(
    on(
      () => workspace()?.id,
      () => {
        setFolders(reconcile({}));
        setOpen(reconcile({}));
        setGitMarks(reconcile({}));
        setFocused("");
        setPending(null);
        if (workspace()?.path) {
          void load("");
          void loadGit();
        }
      },
    ),
  );
  createEffect(on(reviewTick, refresh, { defer: true }));
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  const toggle = (path: string, next = !open[path]) => {
    setOpen(path, next);
    if (next) void load(path);
  };

  const activate = (e: FileEntry) => {
    if (e.kind === "directory") return toggle(e.path);
    openFile(e.path);
    openToolTab("editor");
    props.onOpen();
  };

  const startCreate = (kind: "new-file" | "new-folder", parent: string) => {
    if (parent) {
      setOpen(parent, true);
      void load(parent);
    }
    setPending({ kind, parent, value: "" });
    requestAnimationFrame(() => inlineInput?.focus());
  };

  const startRename = (entry: FileEntry) => {
    setPending({
      kind: "rename",
      parent: parentDir(entry.path),
      target: entry,
      value: entry.name,
    });
    requestAnimationFrame(() => {
      inlineInput?.focus();
      inlineInput?.select();
    });
  };

  const commitPending = async () => {
    const p = pending();
    const id = workspace()?.id;
    if (!p || !id) return;
    const raw = p.value
      .trim()
      .replaceAll("\\", "/")
      .replace(/^\/+|\/+$/g, "");
    if (!raw) {
      setPending(null);
      return;
    }
    const targetPath = p.parent ? `${p.parent}/${raw}` : raw;
    try {
      if (p.kind === "new-file" || p.kind === "new-folder") {
        await call("file_create", {
          workspaceId: id,
          path: targetPath,
          folder: p.kind === "new-folder",
        });
        setPending(null);
        await load(p.parent);
        projectChanged();
        if (p.kind === "new-file") {
          openFile(targetPath);
          openToolTab("editor");
          props.onOpen();
        }
      } else if (p.target) {
        if (targetPath !== p.target.path) {
          await call("file_rename", { workspaceId: id, path: p.target.path, to: targetPath });
          if (openPath() === p.target.path) {
            closeFile(p.target.path);
            openFile(targetPath);
          }
          await load(p.parent);
          projectChanged();
        }
        setPending(null);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not update that item.", { error: true });
    }
  };

  const confirmDelete = async () => {
    const entry = deleting();
    const id = workspace()?.id;
    if (!entry || !id) return;
    setDeleting(null);
    try {
      await call("file_delete", { workspaceId: id, path: entry.path });
      if (entry.kind === "file") closeFile(entry.path);
      await load(parentDir(entry.path));
      projectChanged();
      showToast(`Moved ${entry.name} to the Recycle Bin.`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not delete that item.", { error: true });
    }
  };

  const contextMenu = (event: MouseEvent, entry: FileEntry) => {
    event.preventDefault();
    event.stopPropagation();
    const dir = entry.kind === "directory" ? entry.path : parentDir(entry.path);
    const items: MenuItem[] = [
      { label: "New file…", icon: "file", onSelect: () => startCreate("new-file", dir) },
      { label: "New folder…", icon: "folderPlus", onSelect: () => startCreate("new-folder", dir) },
      "separator",
      { label: "Rename…", icon: "edit", hint: "F2", onSelect: () => startRename(entry) },
      {
        label: "Copy relative path",
        icon: "copy",
        onSelect: () => {
          void navigator.clipboard?.writeText(entry.path).catch(() => {});
          showToast("Copied path.");
        },
      },
      ...(workspace()?.trusted
        ? [
            {
              label: "Reveal in File Explorer",
              icon: "folder" as const,
              onSelect: () =>
                void call("work_open_in", {
                  threadId: threadId() ?? "",
                  workspaceId: workspace()?.id ?? null,
                  app: "explorer",
                  path: entry.path,
                }).catch(() => {}),
            },
          ]
        : []),
      "separator",
      {
        label: "Move to Recycle Bin…",
        icon: "trash",
        danger: true,
        onSelect: () => setDeleting(entry),
      },
    ];
    openMenu(event, entry.name, items);
  };

  const move = (event: KeyboardEvent, entry: FileEntry) => {
    if (event.key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      startRename(entry);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      setDeleting(entry);
      return;
    }
    const rows = [...tree.querySelectorAll<HTMLElement>("[role=treeitem]")];
    const at = rows.findIndex((r) => r.dataset.path === entry.path);
    const go = (row: HTMLElement | undefined) => row?.focus();
    const parent = parentDir(entry.path);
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

  const badgeOf = (mark: GitMark | undefined) =>
    mark === "added" ? "A" : mark === "modified" ? "M" : mark === "deleted" ? "D" : null;

  const Level = (props: { path: string; depth: number }) => (
    <For each={folders[props.path]}>
      {(entry) => {
        const mark = () => gitMarks[entry.path];
        return (
          <>
            <div
              role="treeitem"
              data-path={entry.path}
              data-git={mark()}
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
              onContextMenu={(e) => contextMenu(e, entry)}
              onKeyDown={(e) => move(e, entry)}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true" class="build-caret">
                <Show when={entry.kind === "directory"}>
                  <path d={open[entry.path] ? "M2.5 4.5 6 8l3.5-3.5" : "M4.5 2.5 8 6 4.5 9.5"} />
                </Show>
              </svg>
              <span>{entry.name}</span>
              <Show when={entry.kind === "file" && badgeOf(mark())}>
                {(b) => <span class="bf-git-badge">{b()}</span>}
              </Show>
            </div>
            <Show when={open[entry.path]}>
              <Level path={entry.path} depth={props.depth + 1} />
            </Show>
          </>
        );
      }}
    </For>
  );

  const selectedDir = () => {
    const f = focused();
    if (!f) return "";
    for (const list of Object.values(folders)) {
      const hit = list?.find((e) => e.path === f);
      if (hit) return hit.kind === "directory" ? hit.path : parentDir(hit.path);
    }
    return "";
  };

  return (
    <Show
      when={workspace()?.path}
      fallback={<div class="build-empty">This workspace has no project folder.</div>}
    >
      <div class="bf-files-wrap">
        <header class="bf-files-bar">
          <span class="bf-files-title">Files</span>
          <div class="bf-files-actions">
            <IconButton
              icon="file"
              label="New file"
              onClick={() => startCreate("new-file", selectedDir())}
            />
            <IconButton
              icon="folderPlus"
              label="New folder"
              onClick={() => startCreate("new-folder", selectedDir())}
            />
            <IconButton icon="search" label="Go to file" onClick={() => setGoToFileOpen(true)} />
            <IconButton icon="reload" label="Refresh files" onClick={refresh} />
          </div>
        </header>

        <Show when={pending()}>
          {(p) => (
            <form
              class="bf-file-input-row"
              onSubmit={(e) => {
                e.preventDefault();
                void commitPending();
              }}
            >
              <Icon
                name={
                  p().kind === "new-folder" ? "folder" : p().kind === "rename" ? "edit" : "file"
                }
                size={13}
              />
              <input
                ref={inlineInput}
                type="text"
                aria-label={
                  p().kind === "rename"
                    ? "New name"
                    : p().kind === "new-folder"
                      ? "New folder name"
                      : "New file name"
                }
                placeholder={
                  p().kind === "new-folder"
                    ? "Folder name…"
                    : p().kind === "new-file"
                      ? "File name…"
                      : "New name…"
                }
                value={p().value}
                onInput={(e) => setPending({ ...p(), value: e.currentTarget.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setPending(null);
                  }
                }}
                onBlur={() => setPending(null)}
              />
            </form>
          )}
        </Show>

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
      </div>

      <Dialog
        open={!!deleting()}
        title="Move to Recycle Bin?"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button kind="quiet" autofocus onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button kind="danger" onClick={() => void confirmDelete()}>
              Move to Recycle Bin
            </Button>
          </>
        }
      >
        <p>
          Move <strong>{deleting()?.path}</strong> to the Recycle Bin? You can restore it from there
          if you change your mind.
        </p>
      </Dialog>
    </Show>
  );
}
