import { createEffect, createSignal, For, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { FoundLine } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Dialog, Icon } from "../../ui";
import { threadId } from "../conversation";
import { openToolTab, searchFilesOpen, setSearchFilesOpen } from "../shell/tools";
import { openFile } from "./editor-state";

/** Project content search (Ctrl+Shift+F): bounded, respects .gitignore, jumps directly to line. */
export function SearchFiles() {
  const [query, setQuery] = createSignal("");
  const [lines, setLines] = createSignal<FoundLine[]>([]);
  const [cut, setCut] = createSignal(false);
  const [selected, setSelected] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let seq = 0;

  const search = async (q: string) => {
    const wid = workspace()?.id;
    const trimmed = q.trim();
    if (!wid || !workspace()?.path || !trimmed) {
      seq++;
      setLines([]);
      setCut(false);
      setLoading(false);
      return;
    }
    const mine = ++seq;
    setLoading(true);
    try {
      const res = await call("files_search", {
        workspaceId: wid,
        threadId: threadId(),
        query: trimmed,
      });
      if (mine !== seq) return;
      setLines(res?.lines ?? []);
      setCut(!!res?.cut);
      setSelected(0);
    } catch {
      if (mine === seq) {
        setLines([]);
        setCut(false);
      }
    } finally {
      if (mine === seq) setLoading(false);
    }
  };

  createEffect(() => {
    if (!searchFilesOpen()) return;
    setSelected(0);
    requestAnimationFrame(() => {
      input?.focus();
      input?.select();
    });
  });

  const pick = (item: FoundLine) => {
    openFile(item.path, item.line);
    openToolTab("editor");
    setSearchFilesOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = lines();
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

  return (
    <Dialog
      open={searchFilesOpen()}
      size="medium"
      title="Search project contents"
      onClose={() => setSearchFilesOpen(false)}
    >
      <div class="bf-finder bf-search">
        <div class="bf-finder-input">
          <Icon name="search" size={14} />
          <input
            ref={input}
            type="text"
            aria-label="Search text in project files"
            placeholder="Search across project files…"
            value={query()}
            onInput={(e) => {
              const v = e.currentTarget.value;
              setQuery(v);
              void search(v);
            }}
            onKeyDown={onKeyDown}
          />
          <Show when={lines().length > 0}>
            <span class="bf-finder-count">
              {lines().length}
              {cut() ? "+" : ""}
            </span>
          </Show>
        </div>
        <div class="bf-finder-list" role="listbox" aria-label="Search matches">
          <For
            each={lines()}
            fallback={
              <p class="bf-finder-empty">
                {!query().trim()
                  ? "Type words to search inside project files."
                  : loading()
                    ? "Searching…"
                    : "No matches found."}
              </p>
            }
          >
            {(item, idx) => (
              <button
                type="button"
                role="option"
                class="bf-search-row"
                aria-selected={selected() === idx()}
                data-selected={selected() === idx() ? "" : undefined}
                onMouseEnter={() => setSelected(idx())}
                onClick={() => pick(item)}
              >
                <span class="bf-search-loc">
                  <span class="bf-finder-name">{item.path}</span>
                  <span class="bf-search-line">:{item.line}</span>
                </span>
                <code class="bf-search-text">{item.text}</code>
              </button>
            )}
          </For>
        </div>
        <Show when={cut()}>
          <p class="bf-finder-cut">
            Showing the first {lines().length} matches. Narrow your query.
          </p>
        </Show>
        <div class="bf-finder-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>Enter</kbd> Jump to line
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </Dialog>
  );
}
