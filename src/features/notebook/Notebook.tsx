import { open } from "@tauri-apps/plugin-dialog";
import { createEffect, createSignal, For, lazy, on, onCleanup, Show, untrack } from "solid-js";
import type { ContextAttachment, Note } from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { when } from "../shell/sites";
import {
  hasAttachmentDrag,
  noteToAttachment,
  readDroppedAttachment,
  writeAttachmentDrag,
} from "./attachments";
import { type AutosaveStatus, createNoteAutosave } from "./autosave";
import {
  IconEdit,
  IconExport,
  IconLink,
  IconPlus,
  IconPreview,
  IconSearch,
  IconSend,
  IconTrash,
} from "./icons";
import { keptNote } from "./keep-selection";
import { MarkdownText } from "./MarkdownText";
import { isSafeOpenUrl } from "./markdown";
import "./notebook.css";

// CodeMirror is large, so it loads with the first note.
const MarkdownEditor = lazy(async () => ({
  default: (await import("./MarkdownEditor")).MarkdownEditor,
}));

export function Notebook(props: {
  workspaceId: string;
  onOpenUrl: (url: string) => void;
  /** The note to show, remembered between visits. */
  openNoteId?: string | null;
  onOpenNote?: (id: string | null) => void;
  /** Adds a note to the request being written for the assistant. */
  onAttach?: (attachment: ContextAttachment) => void;
}) {
  const [notes, setNotes] = createSignal<Note[]>([]);
  const [query, setQuery] = createSignal("");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [title, setTitle] = createSignal("");
  const [body, setBody] = createSignal("");
  const [preview, setPreview] = createSignal(false);
  const [status, setStatus] = createSignal<AutosaveStatus>({ kind: "idle" });
  const [error, setError] = createSignal<string | null>(null);
  const [undo, setUndo] = createSignal<{ id: string; title: string } | null>(null);
  const [loading, setLoading] = createSignal(true);

  const selected = () => notes().find((note) => note.id === selectedId()) ?? null;
  const [dragging, setDragging] = createSignal(false);
  const [over, setOver] = createSignal(false);
  let activeWorkspace = props.workspaceId;
  let dragStart: ReturnType<typeof setTimeout> | undefined;

  /** The note as it reads now, including edits still being saved. */
  const attachment = (note: Note) =>
    noteToAttachment(note.id === selectedId() ? { ...note, title: title(), body: body() } : note);

  const autosave = createNoteAutosave({
    save: async (draft) => {
      const saved = await call("note_update", {
        workspaceId: draft.workspaceId,
        id: draft.id,
        title: draft.title,
        body: draft.body,
      });
      setNotes((list) => list.map((note) => (note.id === saved.id ? saved : note)));
    },
    onStatus: setStatus,
  });

  async function refresh(keepId?: string | null): Promise<void> {
    const workspaceId = activeWorkspace;
    const q = query().trim();
    const list = q
      ? await call("note_search", { workspaceId, query: q })
      : await call("note_list", { workspaceId });
    if (props.workspaceId !== workspaceId) return;
    setNotes(list);
    const wanted = keepId === undefined ? selectedId() : keepId;
    const next = list.find((note) => note.id === wanted) ?? list[0] ?? null;
    await selectNote(next);
  }

  /** Selects because someone asked, so it is remembered. */
  async function openNote(note: Note): Promise<void> {
    await selectNote(note);
    props.onOpenNote?.(note.id);
  }

  async function selectNote(note: Note | null): Promise<void> {
    if (!note) {
      await autosave.load(null);
      setSelectedId(null);
      setTitle("");
      setBody("");
      return;
    }
    await autosave.load({
      id: note.id,
      workspaceId: note.workspaceId,
      title: note.title,
      body: note.body,
    });
    const draft = autosave.current();
    setSelectedId(note.id);
    setTitle(draft?.title ?? note.title);
    setBody(draft?.body ?? note.body);
  }

  async function createNote(): Promise<void> {
    setError(null);
    try {
      await autosave.flush();
      const note = await call("note_create", {
        workspaceId: activeWorkspace,
        title: "Untitled",
        body: "",
        source: null,
      });
      setQuery("");
      props.onOpenNote?.(note.id);
      await refresh(note.id);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "The note could not be created.");
    }
  }

  async function deleteSelected(): Promise<void> {
    const note = selected();
    if (!note) return;
    setError(null);
    try {
      await autosave.flush();
      await call("note_delete", { workspaceId: activeWorkspace, id: note.id });
      setUndo({ id: note.id, title: note.title.trim() || "Untitled" });
      await refresh(null);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "The note could not be deleted.");
    }
  }

  async function undoDelete(): Promise<void> {
    const item = undo();
    if (!item) return;
    setError(null);
    try {
      const restored = await call("note_restore", {
        workspaceId: activeWorkspace,
        id: item.id,
      });
      setUndo(null);
      await refresh(restored.id);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "The note could not be restored.");
    }
  }

  async function exportNotes(): Promise<void> {
    setError(null);
    try {
      await autosave.flush();
      const directory = await open({ directory: true, multiple: false, title: "Export notes" });
      if (!directory || Array.isArray(directory)) return;
      const count = await call("note_export", { workspaceId: activeWorkspace, directory });
      setStatus({ kind: "saved" });
      setError(count === 0 ? "There are no notes to export." : null);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "The notes could not be exported.");
    }
  }

  function onTitle(value: string): void {
    setTitle(value);
    autosave.change({ title: value });
  }

  function onBody(value: string): void {
    setBody(value);
    autosave.change({ body: value });
  }

  function openSource(url: string): void {
    if (isSafeOpenUrl(url)) props.onOpenUrl(url);
  }

  createEffect(() => {
    const workspaceId = props.workspaceId;
    setLoading(true);
    setUndo(null);
    setQuery("");
    void (async () => {
      try {
        await autosave.flush();
        activeWorkspace = workspaceId;
        if (props.workspaceId !== workspaceId) return;
        await refresh(untrack(() => props.openNoteId));
      } catch (cause) {
        setError(cause instanceof AppError ? cause.message : "Notes could not be loaded.");
      } finally {
        if (props.workspaceId === workspaceId) setLoading(false);
      }
    })();
  });

  // Another part of the app, such as the greeting, may ask for a note.
  createEffect(
    on(
      () => props.openNoteId,
      (id) => {
        const note = id !== selectedId() && notes().find((n) => n.id === id);
        if (note) void selectNote(note);
      },
      { defer: true },
    ),
  );

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string): void {
    setQuery(value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void refresh(selectedId()).catch((cause) => {
        setError(cause instanceof AppError ? cause.message : "Search failed.");
      });
    }, 200);
  }

  onCleanup(onFlush(() => autosave.flush()));

  // Shows a passage that was just kept. A search in progress is left alone.
  createEffect(
    on(
      keptNote,
      (note) => {
        if (note?.workspaceId === activeWorkspace && !query()) {
          props.onOpenNote?.(note.id);
          void refresh(note.id).catch(() => setError("Notes could not be loaded."));
        }
      },
      { defer: true },
    ),
  );

  onCleanup(() => {
    clearTimeout(searchTimer);
    void autosave.dispose();
  });

  const statusText = () => {
    const current = status();
    if (current.kind === "saving") return "Saving";
    if (current.kind === "saved") return "Saved";
    if (current.kind === "error") return current.message;
    return "";
  };

  return (
    <section class="notebook" aria-label="Notebook">
      <header class="notebook-bar">
        <label class="notebook-search">
          <IconSearch />
          <span class="sr-only">Search notes</span>
          <input
            type="search"
            value={query()}
            placeholder="Search notes"
            onInput={(event) => onSearch(event.currentTarget.value)}
          />
        </label>
        <button
          type="button"
          class="icon-btn"
          onClick={() => void exportNotes()}
          aria-label="Export notes"
        >
          <IconExport />
        </button>
        <button type="button" class="primary-btn" onClick={() => void createNote()}>
          <IconPlus />
          New note
        </button>
      </header>

      <Show when={error()}>
        {(message) => (
          <p class="notebook-banner" role="alert">
            {message()}
          </p>
        )}
      </Show>

      <Show when={undo()}>
        {(item) => (
          <p class="notebook-banner">
            Deleted {item().title}.{" "}
            <button type="button" class="text-btn" onClick={() => void undoDelete()}>
              Undo
            </button>
          </p>
        )}
      </Show>

      <div class="notebook-body">
        <nav class="note-list" aria-label="Notes">
          <Show when={!loading()} fallback={<p class="empty">Loading notes.</p>}>
            <Show
              when={notes().length > 0}
              fallback={
                <p class="empty">
                  {query().trim()
                    ? "No notes match that search. Try different words, or clear the search."
                    : "No notes yet. Highlight a passage on a page and choose Keep in Notebook, or create a note."}
                </p>
              }
            >
              <ul>
                <For each={notes()}>
                  {(note) => (
                    <li>
                      <button
                        type="button"
                        class="note-item"
                        classList={{ selected: note.id === selectedId() }}
                        draggable={true}
                        onDragStart={(event) => {
                          writeAttachmentDrag(event, attachment(note));
                          // Changing the page in this handler can cancel the drag.
                          dragStart = setTimeout(() => setDragging(true));
                        }}
                        onDragEnd={() => {
                          clearTimeout(dragStart);
                          setDragging(false);
                          setOver(false);
                        }}
                        onClick={() => void openNote(note)}
                      >
                        <span class="note-item-title">{note.title.trim() || "Untitled"}</span>
                        <span class="note-item-meta" data-when={note.source ? undefined : ""}>
                          {note.source?.title || note.source?.url || when(note.updatedAt)}
                        </span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </nav>

        <div class="note-pane">
          <Show
            when={selected()}
            fallback={
              <p class="empty">
                {notes().length === 0
                  ? "Create a note, or keep a passage from a page, to start writing."
                  : "Select a note from the list to read or edit it."}
              </p>
            }
          >
            {(note) => (
              <>
                <div class="note-toolbar">
                  <input
                    class="note-title"
                    value={title()}
                    aria-label="Note title"
                    onInput={(event) => onTitle(event.currentTarget.value)}
                  />
                  <button
                    type="button"
                    class="icon-btn"
                    aria-pressed={preview()}
                    aria-label={preview() ? "Edit note" : "Preview note"}
                    onClick={() => setPreview((value) => !value)}
                  >
                    {preview() ? <IconEdit /> : <IconPreview />}
                  </button>
                  <Show when={props.onAttach}>
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label="Add to assistant request"
                      title="Add to assistant request"
                      onClick={() => props.onAttach?.(attachment(note()))}
                    >
                      <IconSend />
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="icon-btn"
                    aria-label="Delete note"
                    onClick={() => void deleteSelected()}
                  >
                    <IconTrash />
                  </button>
                </div>
                <Show when={note().source}>
                  {(source) => (
                    <p class="note-source">
                      <IconLink />
                      <button
                        type="button"
                        class="text-btn"
                        onClick={() => openSource(source().url)}
                      >
                        {source().title.trim() || source().url}
                      </button>
                    </p>
                  )}
                </Show>
                <Show
                  when={preview()}
                  fallback={
                    <MarkdownEditor
                      noteId={note().id}
                      value={body()}
                      label="Note body"
                      onChange={onBody}
                    />
                  }
                >
                  <MarkdownText class="note-preview" source={body()} onOpenUrl={props.onOpenUrl} />
                </Show>
                <p class="note-status" aria-live="polite">
                  {statusText()}
                </p>
              </>
            )}
          </Show>
        </div>
      </div>

      <Show when={dragging() && props.onAttach}>
        <div
          class="note-drop"
          role="none"
          classList={{ over: over() }}
          onDragOver={(event) => {
            if (!hasAttachmentDrag(event)) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            const dropped = readDroppedAttachment(event);
            setDragging(false);
            setOver(false);
            if (dropped) props.onAttach?.(dropped);
          }}
        >
          <IconSend />
          Drop here to add it to your request
        </div>
      </Show>
    </section>
  );
}
