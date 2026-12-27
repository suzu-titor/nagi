import { createEffect, createSignal, For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { Dialog, Icon } from "../../ui";
import { threadId } from "../conversation";
import { goToFileOpen, openToolTab, setGoToFileOpen } from "../shell/tools";
import { openFile } from "./editor-state";

/** Quick file opener (Ctrl+P): respects .gitignore and cancels prior queries on the next letter. */
export function GoToFile() {
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<string[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let seq = 0;

  const search = async (q: string) => {
    const wid = workspace()?.id;
    if (!wid || !workspace()?.path) {
      setResults([]);
      return;
    }
    const mine = ++seq;
    setLoading(true);
    try {
      const found = await call("files_find", {
        workspaceId: wid,
        threadId: threadId(),
        query: q,
      });
      if (mine !== seq) return;
      setResults(found ?? []);
      setSelected(0);
    } catch {
      if (mine === seq) setResults([]);
    } finally {
      if (mine === seq) setLoading(false);
    }
  };

  createEffect(() => {
    if (!goToFileOpen()) return;
    setQuery("");
    setSelected(0);
    void search("");
    requestAnimationFrame(() => input?.focus());
  });

  const pick = (path: string) => {
    openFile(path);
    openToolTab("editor");
    setGoToFileOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = results();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.length) setSelected((i) => (i + 1) % list.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.length) setSelected((i) => (i - 1 + list.length) % list.length);
    } else if (e.key === "Enter") {
      const chosen = list[selected()];
      if (chosen) {
        e.preventDefault();
        pick(chosen);
      }
    }
  };

  const splitPath = (path: string) => {
    const idx = path.lastIndexOf("/");
    return idx < 0
      ? { name: path, dir: "" }
      : { name: path.slice(idx + 1), dir: path.slice(0, idx) };
  };

  return (
    <Dialog
      open={goToFileOpen()}
      size="medium"
      title="Go to file"
      onClose={() => setGoToFileOpen(false)}
    >
      <div class="bf-finder">
        <div class="bf-finder-input">
          <Icon name="search" size={14} />
          <input
            ref={input}
            type="text"
            aria-label="Find a file by name"
            placeholder="Type a file name…"
            value={query()}
            onInput={(e) => {
              const v = e.currentTarget.value;
              setQuery(v);
              void search(v);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div class="bf-finder-list" role="listbox" aria-label="Matching files">
          <For
            each={results()}
            fallback={
              <p class="bf-finder-empty">
                {loading() ? "Searching…" : "No matching files in this project."}
              </p>
            }
          >
            {(path, idx) => {
              const parts = splitPath(path);
              return (
                <button
                  type="button"
                  role="option"
                  class="bf-finder-row"
                  aria-selected={selected() === idx()}
                  data-selected={selected() === idx() ? "" : undefined}
                  onMouseEnter={() => setSelected(idx())}
                  onClick={() => pick(path)}
                >
                  <Icon name="file" size={14} />
                  <span class="bf-finder-name">{parts.name}</span>
                  <Show when={parts.dir}>
                    <span class="bf-finder-dir">{parts.dir}</span>
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
        <div class="bf-finder-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>Enter</kbd> Open
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </Dialog>
  );
}
