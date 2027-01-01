/** Every bookmark, under the folder it lies in, with search and removal. */
import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { workspace, workspaces } from "../../lib/app-state";
import type { Bookmark } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Dialog, IconButton, rowsMove } from "../../ui";
import { attempt, refreshBookmarks } from "../shell/data";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import { BringDialog } from "../welcome/BringDialog";

const PAGE = 200;

interface Folder {
  key: string;
  /** What it is called, with the folders around it. */
  name: string;
  marks: Bookmark[];
}

/** Folders by name, with the bookmarks of each in the order they were made. */
export function inFolders(
  marks: Bookmark[],
  place: (workspaceId: string | null) => string | undefined,
): Folder[] {
  const folders = new Map<string, Folder>();
  for (const mark of marks) {
    const name = mark.folder.length
      ? mark.folder.join(" / ")
      : (place(mark.workspaceId) ?? "Bookmarks");
    const key = `${mark.folder.length ? "folder" : "place"}:${name}`;
    const folder = folders.get(key) ?? { key, name, marks: [] };
    folder.marks.push(mark);
    folders.set(key, folder);
  }
  return [...folders.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function matches(mark: Bookmark, words: string): boolean {
  const text = `${mark.title} ${mark.url} ${mark.folder.join(" ")}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function Bookmarks(props: { openUrl: (url: string) => void }) {
  const [query, setQuery] = createSignal("");
  const [marks, setMarks] = createSignal<Bookmark[]>();
  const [most, setMost] = createSignal(PAGE);
  const [bringing, setBringing] = createSignal(false);
  const [leaving, setLeaving] = createSignal<Folder | null>(null);

  const load = () =>
    attempt("Couldn't read your bookmarks", async () => {
      const places = new Set([null, workspace()?.id ?? null, ...workspaces().map((w) => w.id)]);
      const lists = await Promise.all(
        [...places].map((workspaceId) => call("bookmark_list", { workspaceId })),
      );
      const unique = new Map(lists.flat().map((mark) => [mark.id, mark]));
      setMarks([...unique.values()].sort((a, b) => b.createdAt - a.createdAt));
    });
  onMount(() => void load());

  const found = createMemo(() => {
    const words = query().trim();
    return (marks() ?? []).filter((mark) => !words || matches(mark, words));
  });
  const place = (id: string | null) =>
    [workspace(), ...workspaces()].find((w) => id && w?.id === id)?.name;
  const folders = createMemo(() => {
    let left = most();
    return inFolders(found(), place).flatMap((folder) => {
      const shown = folder.marks.slice(0, left);
      left -= shown.length;
      return shown.length ? [{ ...folder, shown }] : [];
    });
  });

  const remove = (gone: Bookmark[]) =>
    attempt("Couldn't remove that", async () => {
      const ids = gone.map((mark) => mark.id);
      await call("bookmark_remove_many", { ids });
      setMarks((all) => all?.filter((mark) => !ids.includes(mark.id)));
      await refreshBookmarks();
    });

  return (
    <>
      <div class="se-tools">
        <input
          type="search"
          class="se-field"
          aria-label="Search bookmarks"
          placeholder="Search bookmarks"
          spellcheck={false}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setMost(PAGE);
          }}
        />
        <Button onClick={() => setBringing(true)}>From another browser…</Button>
      </div>
      <Show when={marks() && found().length === 0}>
        <p class="se-empty">
          {query().trim()
            ? "No bookmarks match that."
            : "No bookmarks yet. Bookmark a page with the star in the address field, or bring yours over from another browser."}
        </p>
      </Show>
      <For each={folders()}>
        {(folder) => (
          <section class="st-group se-day se-folder">
            <div class="se-folder-head">
              <h3 dir="auto">{folder.name}</h3>
              <IconButton
                icon="trash"
                size={14}
                label={`Remove everything in ${folder.name}`}
                onClick={() => setLeaving(folder)}
              />
            </div>
            <ul ref={rowsMove}>
              <For each={folder.shown}>
                {(mark) => (
                  <li>
                    <SiteMark url={mark.url} title={mark.title} />
                    <button
                      type="button"
                      class="se-entry"
                      title={mark.url}
                      onClick={() => props.openUrl(mark.url)}
                    >
                      <span dir="auto">{mark.title || siteName(mark.url)}</span>
                      <small>{siteName(mark.url)}</small>
                    </button>
                    <IconButton
                      icon="close"
                      size={14}
                      label={`Remove ${mark.title || mark.url}`}
                      onClick={() => void remove([mark])}
                    />
                  </li>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
      <Show when={found().length > most()}>
        <div class="se-actions">
          <Button onClick={() => setMost((n) => n + PAGE)}>Show more</Button>
        </div>
      </Show>
      <Dialog
        open={leaving() !== null}
        title={`Remove ${leaving()?.name}?`}
        onClose={() => setLeaving(null)}
        footer={
          <>
            <Button kind="quiet" autofocus onClick={() => setLeaving(null)}>
              Keep them
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const gone = leaving()?.marks ?? [];
                setLeaving(null);
                void remove(gone);
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p>
          {leaving()?.marks.length === 1
            ? "The bookmark in it goes too."
            : `The ${leaving()?.marks.length} bookmarks in it go too.`}{" "}
          This can't be undone.
        </p>
      </Dialog>
      <BringDialog open={bringing()} onClose={() => setBringing(false)} onDone={load} />
    </>
  );
}
