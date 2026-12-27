import { createMemo, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Note, PageSource } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { fitted } from "./cite";
import { addToPage, editorLink } from "./editor-link";
import { MiniCover } from "./library";
import {
  createNotebook,
  createPage,
  flushPages,
  isSaved,
  loadNotebooks,
  nameOf,
  notebooks,
  saveProblem,
  saveStatus,
  withLatest,
} from "./pages";
import { usualNotebook } from "./writing";

export interface SaveRequest {
  title: string;
  body: string;
  sources: PageSource[];
}

interface Asking extends SaveRequest {
  workspaceId: string;
  /** The project's pages, changed last first. */
  pages: Note[];
  done: (saved: boolean) => void;
}

const [asking, setAsking] = createSignal<Asking | null>(null);

/** Lets the person choose where something goes. True once it is there, false when cancelled. */
export async function saveToNotebook(request: SaveRequest): Promise<boolean> {
  const current = workspace();
  if (!current) throw new AppError("invalid", "Open a project before saving to a notebook.");
  asking()?.done(false);
  const [all] = await Promise.all([
    call("note_list", { workspaceId: current.id, notebookId: null }),
    loadNotebooks(current.id),
  ]);
  return new Promise((resolve) => {
    setAsking({
      ...request,
      workspaceId: current.id,
      pages: all.map(withLatest),
      done: (saved) => {
        setAsking(null);
        resolve(saved);
      },
    });
  });
}

const SHOWN_PAGES = 6;
const NEW_BOOK = "new-notebook";

function Choose(props: {
  asking: Asking;
  onShow?: (at: { notebookId: string; noteId: string }) => void;
}) {
  const form = createUniqueId();
  const openNow = () => props.asking.pages.find((p) => p.id === session.openNoteId);
  const caret = () => editorLink()?.hasCaret(openNow()?.id ?? "") ?? false;
  const usual = () =>
    openNow() ? "here" : `in:${usualNotebook(notebooks) ?? notebooks[0]?.id ?? NEW_BOOK}`;
  /** "here", "in:" and a notebook, or "end:" and a page. */
  const [place, setPlace] = createSignal(usual());
  const [query, setQuery] = createSignal("");
  const [bookTitle, setBookTitle] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let list!: HTMLDivElement;

  const fits = (text: string) => text.toLowerCase().includes(query().trim().toLowerCase());
  const books = createMemo(() => notebooks.filter((b) => fits(nameOf(b))));
  const ends = createMemo(() =>
    props.asking.pages
      .filter((p) => (p.id !== openNow()?.id || query().trim()) && fits(nameOf(p)))
      .slice(0, SHOWN_PAGES),
  );
  const showsHere = () => !!openNow() && !query().trim();
  /** Nothing goes to a place that is not on screen. */
  const listed = createMemo(
    () =>
      (place() === "here" && showsHere()) ||
      place() === `in:${NEW_BOOK}` ||
      books().some((b) => place() === `in:${b.id}`) ||
      ends().some((p) => place() === `end:${p.id}`),
  );
  /** A search chooses the first thing it finds, so Enter saves there. */
  const find = (words: string) => {
    setQuery(words);
    const [book] = books();
    const [end] = ends();
    if (!words.trim()) setPlace(usual());
    else setPlace(book ? `in:${book.id}` : end ? `end:${end.id}` : "");
  };
  const bookOf = (note: Note) => notebooks.find((b) => b.id === note.notebookId);

  const add = async (note: Note, at: "cursor" | "end"): Promise<Note> => {
    addToPage(note, props.asking.body, props.asking.sources, at);
    await flushPages(note.id);
    return note;
  };
  const make = async (notebookId: string): Promise<Note> => {
    const { workspaceId, title, body, sources } = props.asking;
    let into = notebookId;
    if (into === NEW_BOOK) {
      const cover = {
        title: bookTitle().trim() || "Notes",
        color: "sand",
        symbol: "book",
        texture: "cloth",
      } as const;
      into = (await createNotebook(workspaceId, cover)).id;
      // Trying again must not make a second one.
      find("");
      setPlace(`in:${into}`);
    }
    return createPage({
      workspaceId,
      notebookId: into,
      title,
      ...fitted(body, sources, []),
    });
  };
  const save = async () => {
    if (busy() || !listed()) return;
    setBusy(true);
    setError(null);
    try {
      const [kind, id = ""] = place().split(/:(.*)/s);
      const here = openNow();
      const end = props.asking.pages.find((p) => p.id === id);
      const note =
        kind === "here" && here
          ? await add(here, caret() ? "cursor" : "end")
          : kind === "end" && end
            ? await add(end, "end")
            : await make(id);
      const added = `Added to “${nameOf(note)}”`;
      showToast(
        isSaved(note.id)
          ? `Saved to “${nameOf(note)}”`
          : saveStatus(note.id) === "refused"
            ? `${added}, but it is not saved. ${saveProblem(note.id)}`
            : `${added}. Nagi is still trying to save it.`,
        {
          error: !isSaved(note.id),
          action: {
            label: "Show",
            run: () => {
              const { notebookId, id: noteId } = note;
              props.onShow?.({ notebookId, noteId });
            },
          },
        },
      );
      props.asking.done(true);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "This could not be saved.");
      setBusy(false);
    }
  };

  const Choice = (p: { value: string; children: JSX.Element }) => (
    <label class="nb-choice">
      <input
        type="radio"
        name={`${form}-place`}
        value={p.value}
        checked={place() === p.value}
        onChange={() => setPlace(p.value)}
      />
      {p.children}
    </label>
  );

  return (
    <Dialog
      open={true}
      title="Save to notebook"
      onClose={() => props.asking.done(false)}
      footer={
        <>
          <Button kind="quiet" onClick={() => props.asking.done(false)}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={busy() || !listed()}>
            Save to notebook
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="nb-save"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          class="ui-field nb-find"
          type="search"
          autofocus
          aria-label="Find a page or notebook"
          placeholder="Find a page or notebook"
          value={query()}
          onInput={(e) => find(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            const rows = [...list.querySelectorAll<HTMLInputElement>("input[type=radio]")];
            (rows.find((r) => r.checked) ?? rows[0])?.focus();
          }}
        />
        <div ref={list} class="nb-places">
          <Show when={showsHere() && openNow()}>
            {(note) => (
              <fieldset>
                <legend>The open page</legend>
                <Choice value="here">
                  <span>
                    {caret() ? "At the cursor in" : "At the end of"} “{nameOf(note())}”
                  </span>
                </Choice>
              </fieldset>
            )}
          </Show>
          <fieldset>
            <legend>A new page in</legend>
            <For each={books()}>
              {(b) => (
                <Choice value={`in:${b.id}`}>
                  <MiniCover notebook={b} width={16} />
                  <span>{nameOf(b)}</span>
                </Choice>
              )}
            </For>
            <Choice value={`in:${NEW_BOOK}`}>
              <span>New notebook</span>
            </Choice>
            <Show when={place() === `in:${NEW_BOOK}`}>
              <input
                class="ui-field nb-find nb-book-title"
                type="text"
                aria-label="Notebook title"
                placeholder="Notebook title"
                maxLength={120}
                value={bookTitle()}
                onInput={(e) => setBookTitle(e.currentTarget.value)}
              />
            </Show>
          </fieldset>
          <Show when={ends().length > 0}>
            <fieldset>
              <legend>The end of a page</legend>
              <For each={ends()}>
                {(note) => (
                  <Choice value={`end:${note.id}`}>
                    <span>{nameOf(note)}</span>
                    <small>{bookOf(note) ? nameOf(bookOf(note) as { title: string }) : ""}</small>
                  </Choice>
                )}
              </For>
            </fieldset>
          </Show>
        </div>
        <Show when={error()}>
          <p class="nb-save-error" role="alert">
            {error()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}

/** Mounted once by the app. `onShow` brings a page into view. */
export function SaveToNotebook(props: {
  onShow?: (at: { notebookId: string; noteId: string }) => void;
}) {
  return (
    <Show when={asking()} keyed>
      {(now) => <Choose asking={now} onShow={props.onShow} />}
    </Show>
  );
}
