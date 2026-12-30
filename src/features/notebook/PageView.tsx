import { createEffect, createMemo, createSignal, type JSX, lazy, on, Show } from "solid-js";
import { session } from "../../lib/app-state";
import type { ContextAttachment, Note, Notebook, PageCard, PageSource } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Icon, IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { hasAttachmentDrag, noteToAttachment, reveal, stopReveal } from "../conversation";
import { isSafeOpenUrl, MarkdownText } from "../markdown";
import { openNotebookSwitcher } from "../research/NotebookSwitcher";
import { openBag } from "../research/place";
import { AllPages } from "./all/AllPages";
import { adoptRuns, meetProviders, openAsks, recipient, startAsk } from "./asks";
import { Contents, dragPage, newPageMenu } from "./Contents";
import { showTag } from "./cards";
import { lookup, numbered } from "./cite";
import { tickTask } from "./editor-link";
import { Links } from "./Links";
import { HiddenMark, MiniCover } from "./library";
import { MAX_TITLE_CHARS } from "./limits";
import {
  ALL_PAGES,
  addPage,
  freshPage,
  plainPages,
  setFreshPage,
  templatePages,
  titleOf,
} from "./linked";
import { pageMenu } from "./page-menu";
import { editPage, loadedNotebook, nameOf, openPage, pages, tell } from "./pages";
import { PageProps } from "./props/PageProps";
import { SaveState } from "./SaveState";
import { type Showing, SourceList } from "./SourceList";
import { findWaitingReplies } from "./waiting";
import { writing } from "./writing";

// CodeMirror is large, so it loads with the first page.
const PageEditor = lazy(async () => ({
  default: (await import("./editor/PageEditor")).PageEditor,
}));

const scrolls = new Map<string, number>();

export interface PageViewProps {
  book: Notebook;
  noteId: string | null;
  full: boolean;
  onFull: (full: boolean) => void;
  onClose?: () => void;
  onOpenUrl: (url: string) => void;
}

export function PageView(props: PageViewProps) {
  const note = () => pages.find((p) => p.id === props.noteId) ?? null;
  const inResearch = () => session.layout === "research";
  const open = (id: string) => openPage(props.book.id, id);
  const back = () => {
    if (inResearch() && props.full) openBag();
    else openPage(null, null);
  };
  const add = (from: PageCard | null = null) => void addPage(props.book.id, from);
  /** The page list as a menu, where there is no room for the column. */
  const list = (event: MouseEvent & { currentTarget: HTMLElement }) => {
    const row = (id: string, label: string) => ({
      ...{ label, checked: id === props.noteId, onSelect: () => open(id) },
    });
    const templates = templatePages();
    const fresh = newPageMenu(props.book, add);
    openMenu(event.currentTarget, "Pages", [
      row(ALL_PAGES, "All pages"),
      "separator",
      ...plainPages().map((p) => row(p.id, nameOf(p))),
      ...(templates.length ? [{ heading: "Templates" }] : []),
      ...templates.map((p) => row(p.id, nameOf(p))),
      ...(pages.length ? ["separator" as const] : []),
      {
        ...{ label: "New page", icon: "plus" as const },
        ...(fresh.length ? { items: fresh } : { onSelect: () => add() }),
      },
    ]);
  };

  const Head = (p: { note?: Note; children?: JSX.Element }) => (
    <header class="nb-head">
      <div class="nb-where">
        <IconButton
          icon="back"
          label={inResearch() && props.full ? "Bag" : "All notebooks"}
          onClick={back}
        />
        <MiniCover notebook={props.book} />
        <button
          type="button"
          class="nb-where-title"
          title="Pages in this notebook"
          aria-haspopup="menu"
          draggable={!!p.note}
          onDragStart={(e) => p.note && dragPage(e, p.note)}
          onClick={list}
        >
          <span>{nameOf(props.book)}</span>
          <HiddenMark book={props.book} />
          <Icon name="down" size={12} />
        </button>
        <Show when={inResearch()}>
          <IconButton
            icon="notebook"
            size={14}
            label="Switch notebook"
            keys="Ctrl+Shift+B"
            onClick={openNotebookSwitcher}
          />
        </Show>
      </div>
      {p.children}
      <Button kind="quiet" class="nb-full" onClick={() => props.onFull(!props.full)}>
        {props.full ? "Beside the page" : "Open full width"}
      </Button>
      <button
        type="button"
        class="ui-icon-button nb-full-icon"
        aria-label={props.full ? "Beside the page" : "Open full width"}
        title={props.full ? "Beside the page" : "Open full width"}
        onClick={() => props.onFull(!props.full)}
      >
        <svg class="ui-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M9.5 3H13v3.5M6.5 13H3V9.5M13 3 9.2 6.8M3 13l3.8-3.8"
            fill="none"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <Show when={props.onClose}>
        {(close) => (
          <IconButton
            icon="close"
            size={14}
            label="Hide notebook"
            class="nb-close"
            onClick={() => close()()}
          />
        )}
      </Show>
    </header>
  );

  return (
    <div class="nb-open">
      <Contents
        book={props.book}
        current={props.noteId}
        backLabel={inResearch() && props.full ? "Bag" : "Notebooks"}
        hideBack={inResearch() && props.full}
        onOpen={open}
        onNew={add}
        onBack={back}
      />
      <Show
        when={note()}
        fallback={
          <div class="nb-page">
            <Head />
            <Show when={props.noteId === ALL_PAGES && loadedNotebook() === props.book.id}>
              <AllPages book={props.book} onOpen={open} />
            </Show>
            <Show
              when={
                props.noteId !== ALL_PAGES &&
                loadedNotebook() === props.book.id &&
                pages.length === 0
              }
            >
              <div class="nb-empty">
                <h1>This notebook has no pages yet</h1>
                <p>
                  Write one, or select a passage on a web page and keep it. It will arrive here with
                  its source.
                </p>
                <Button kind="primary" onClick={() => add()}>
                  New page
                </Button>
              </div>
            </Show>
          </div>
        }
      >
        {(now) => (
          <Sheet
            {...props}
            note={now()}
            head={(children) => <Head note={now()}>{children}</Head>}
          />
        )}
      </Show>
    </div>
  );
}

function Sheet(
  props: PageViewProps & {
    note: Note;
    head: (children: JSX.Element) => JSX.Element;
  },
) {
  /** A page row belongs in its list or the conversation. Here it would be typed in as its title. */
  const notHere = (event: DragEvent) => {
    if (!hasAttachmentDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
  };
  const [reading, setReading] = createSignal(false);
  const [showing, setShowing] = createSignal<Showing | null>(null);
  const numbers = createMemo(() => numbered(props.note.body, props.note.sources));
  let scroller!: HTMLDivElement;
  let title!: HTMLTextAreaElement;
  let lit: HTMLElement | null = null;

  createEffect(
    on(
      () => props.note.id,
      (id) => {
        setShowing(null);
        lit = null;
        // Read now: this page may be too short for where the last one was, and that scrolls too.
        const at = scrolls.get(id) ?? 0;
        requestAnimationFrame(() => {
          scroller.scrollTop = at;
        });
        if (freshPage() !== id) return;
        setFreshPage(null);
        queueMicrotask(() => title.focus({ preventScroll: true }));
      },
    ),
  );
  meetProviders();
  findWaitingReplies();
  // Replies wait here even while the page is only being read.
  createEffect(() => adoptRuns(props.note.id));

  const mark = (marker: HTMLElement | null) => {
    if (lit) delete lit.dataset.open;
    lit = marker;
    if (marker) marker.dataset.open = "";
  };
  const show = async (source: PageSource, marker: HTMLElement | null = null) => {
    mark(marker);
    if (!source.excerpt) {
      if (isSafeOpenUrl(source.url)) props.onOpenUrl(source.url);
      // Research kept this one: it has no page of its own.
      else if (source.url.startsWith("nagi:source/")) await reveal({ url: source.url, text: "" });
      return;
    }
    const { id, url, excerpt } = source;
    const known = props.note.sources.some((s) => s.id === id);
    setShowing({ id, result: "opening" });
    const result = await reveal({ url, text: excerpt });
    if (result === "stopped" || showing()?.id !== id) return;
    setShowing({ id, result });
    if (known || result === "shown") return;
    showToast(
      result === "changed"
        ? "This page has changed since you captured it."
        : "The page could not be opened.",
      { error: true },
    );
  };
  const clear = () => {
    if (!showing()) return false;
    stopReveal();
    mark(null);
    setShowing(null);
    return true;
  };
  const toPage = async (id: string) => {
    const { workspaceId, id: from } = props.note;
    try {
      const there =
        pages.find((p) => p.id === id) ??
        (await call("note_list", { workspaceId, notebookId: null })).find((p) => p.id === id);
      if (session.openNoteId !== from) return;
      if (there) openPage(there.notebookId, id);
      else showToast("That page is not in this project any more.");
    } catch (cause) {
      tell(cause, "The page could not be opened.");
    }
  };
  const build = (item: ContextAttachment) => {
    void import("../handoff/start").then((s) => s.buildFrom([item], null));
  };
  const text = () => scroller.querySelector<HTMLElement>(".cm-content");
  const write = () => {
    setReading(false);
    requestAnimationFrame(() => text()?.focus({ preventScroll: true }));
  };
  const whole = (action: "summary" | "brief") => {
    setReading(false);
    startAsk(props.note, action, "");
  };
  const more = (event: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      event.currentTarget,
      "This page",
      [
        {
          label: reading() ? "Edit" : "Reading view",
          icon: reading() ? "edit" : "research",
          onSelect: () => (reading() ? write() : setReading(true)),
        },
        "separator",
        // These send the page at once, so it says to whom.
        {
          label: "Summarize this page",
          icon: "file",
          hint: recipient() ?? undefined,
          onSelect: () => whole("summary"),
        },
        {
          label: "Draft a brief",
          icon: "review",
          hint: recipient() ?? undefined,
          onSelect: () => whole("brief"),
        },
        {
          label: "Build from this",
          icon: "build",
          onSelect: () => build(noteToAttachment(props.note)),
        },
        "separator",
        ...pageMenu(props.note),
      ] satisfies MenuItem[],
      "end",
    );

  return (
    <div class="nb-page">
      {props.head(
        <>
          <SaveState noteId={props.note.id} />
          <Show when={reading()}>
            <Button onClick={write}>Edit</Button>
          </Show>
          <IconButton icon="more" label="More for this page" class="nb-more" onClick={more} />
        </>,
      )}
      <div
        class="nb-scroll"
        ref={scroller}
        onScroll={() => scrolls.set(props.note.id, scroller.scrollTop)}
        on:dragover={{ handleEvent: notHere, capture: true }}
        on:drop={{ handleEvent: notHere, capture: true }}
      >
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the text itself takes the keyboard */}
        <article
          class="nb-sheet"
          data-font={writing().font}
          data-width={writing().width}
          onClick={(e) => {
            if (e.target === e.currentTarget && !reading()) text()?.focus({ preventScroll: true });
          }}
        >
          <textarea
            ref={title}
            class="nb-title"
            rows={1}
            aria-label="Page title"
            placeholder="Untitled"
            maxLength={MAX_TITLE_CHARS}
            value={props.note.title}
            onInput={(e) =>
              editPage(props.note, { title: e.currentTarget.value.replace(/\s*\n\s*/g, " ") })
            }
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.isComposing) return;
              e.preventDefault();
              write();
            }}
          />
          <PageProps book={props.book} note={props.note} />
          <Show
            when={reading()}
            fallback={
              <PageEditor
                note={props.note}
                active={showing()?.id ?? null}
                onSource={(source, marker) => void show(source, marker)}
                onOpenNote={(id) => void toPage(id)}
                onOpenUrl={props.onOpenUrl}
                onBuild={build}
                onEscape={clear}
              />
            }
          >
            <MarkdownText
              class="nb-text"
              source={props.note.body}
              titleOf={titleOf}
              onOpenTag={showTag}
              onTick={(at) => tickTask(props.note, at)}
              onOpenUrl={props.onOpenUrl}
              onOpenNote={(id) => void toPage(id)}
              cite={lookup(numbers(), props.note.sources)}
              onCite={(id, marker) => {
                const source = props.note.sources.find((s) => s.id === id);
                if (source) void show(source, marker);
              }}
            />
            <Show when={openAsks(props.note.id).length > 0}>
              <p class="nb-waiting">
                A reply is waiting in the text.{" "}
                <button type="button" onClick={write}>
                  Go to it
                </button>
              </p>
            </Show>
          </Show>
          <SourceList
            note={props.note}
            numbers={numbers()}
            showing={showing()}
            onSource={(source) => void show(source)}
          />
          <Links note={props.note} onOpen={(id) => void toPage(id)} />
        </article>
      </div>
    </div>
  );
}
