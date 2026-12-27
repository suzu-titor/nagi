/** Every sticky note there is, as a wall of paper. Pressing one takes it off to write on. */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { unwrap } from "solid-js/store";
import type { Sticky } from "../../lib/commands/sticky";
import { TINTS } from "../../lib/commands/sticky";
import { Button, Icon, IconButton, type MenuItem, openMenu } from "../../ui";
import { addContext, focusComposer } from "../conversation";
import { day } from "../notebook/library/dates";
import { nameOf, notebooks, openPage } from "../notebook/pages";
import { usualNotebook } from "../notebook/writing";
import { showPanel } from "../shell/view";
import { newNote, openNote, sheet } from "./open";
import { projectOf } from "./origin";
import { Origin, TINT_NAMES, Words } from "./parts";
import { loaded, loadStickies, look, removeSticky, stickies, stickyOf, toNotebook } from "./state";
import { nameOfNote, textOf } from "./words";
import "../notebook/library/library.css";
import "./sticky.css";

/** Goes with the message that is being written, and only because it was put there. */
function addToMessage(note: Sticky): void {
  const { id, sources } = unwrap(note);
  const item = { kind: "note", id, title: nameOfNote(note), content: textOf(note) } as const;
  if (!addContext({ ...item, sources: sources.map((s) => ({ ...s })) })) return;
  showPanel("agent");
  focusComposer();
}

function menuOf(note: Sticky): MenuItem[] {
  const { id } = note;
  const usual = notebooks.find((b) => b.id === (usualNotebook(notebooks) ?? notebooks[0]?.id));
  return [
    { label: "Open", icon: "note", onSelect: () => void openNote({ id }) },
    {
      label: note.pinned ? "Unpin" : "Pin to the top",
      icon: "pin",
      onSelect: () => void look(id, { pinned: !note.pinned }),
    },
    {
      label: "Paper",
      items: TINTS.map((tint) => ({
        label: TINT_NAMES[tint],
        checked: note.tint === tint,
        onSelect: () => void look(id, { tint }),
      })),
    },
    { label: "Add to message", icon: "agent", onSelect: () => addToMessage(note) },
    "separator",
    {
      label: usual ? `Make it a page in “${nameOf(usual)}”` : "Make it a notebook page",
      icon: "notebook",
      onSelect: () => void toNotebook(id, usual?.id ?? null),
    },
    ...(notebooks.length > 1
      ? [
          {
            label: "Move to another notebook",
            items: notebooks
              .filter((b) => b.id !== usual?.id)
              .map((b) => ({ label: nameOf(b), onSelect: () => void toNotebook(id, b.id) })),
          },
        ]
      : []),
    "separator",
    {
      label: "Delete note",
      icon: "trash",
      danger: true,
      hint: "Delete",
      onSelect: () => void removeSticky(id),
    },
  ];
}

/** The height of one row of the grid. A note takes as many as it needs. */
const ROW = 4;
const GAP = 16;

function Paper(props: {
  note: Sticky;
  tab: 0 | -1;
  onFocus: () => void;
  onOpenUrl: (url: string) => void;
}) {
  let item!: HTMLLIElement;
  let paper!: HTMLDivElement;
  const [rows, setRows] = createSignal(40);
  onMount(() => {
    if (typeof ResizeObserver !== "function") return;
    const sized = new ResizeObserver(() =>
      setRows(Math.ceil((paper.offsetHeight + GAP) / ROW) || 40),
    );
    sized.observe(paper);
    onCleanup(() => sized.disconnect());
  });
  const name = () => nameOfNote(props.note);
  const menu = (at: HTMLElement | MouseEvent) =>
    openMenu(at, `Note: ${name()}`, menuOf(props.note), "end");
  return (
    <li
      ref={item}
      data-note={props.note.id}
      data-out={sheet()?.id() === props.note.id ? "" : undefined}
      style={{ "grid-row-end": `span ${rows()}` }}
      onFocusIn={() => props.onFocus()}
      onContextMenu={(e) => menu(e)}
    >
      <div ref={paper} class="sn-paper" data-tint={props.note.tint}>
        <button
          type="button"
          class="sn-open"
          tabIndex={props.tab}
          aria-label={`${name()}${props.note.pinned ? ", pinned" : ""}, ${day(props.note.updatedAt)}`}
          onClick={() => void openNote({ id: props.note.id })}
        >
          <Words note={props.note} />
        </button>
        <footer>
          <Origin
            source={props.note.sources[0]}
            workspaceId={props.note.workspaceId}
            tabIndex={props.tab}
            onOpenUrl={props.onOpenUrl}
          />
          <time dateTime={new Date(props.note.updatedAt).toISOString()}>
            {day(props.note.updatedAt)}
          </time>
          <IconButton
            icon="more"
            size={14}
            label={`More for ${name()}`}
            class="sn-more"
            tabIndex={props.tab}
            aria-haspopup="menu"
            onClick={(e) => menu(e.currentTarget)}
          />
        </footer>
        <IconButton
          icon="pin"
          size={14}
          label={props.note.pinned ? "Unpin" : "Pin to the top"}
          class="sn-pin"
          filled={props.note.pinned}
          pressed={props.note.pinned}
          tabIndex={props.tab}
          onClick={() => void look(props.note.id, { pinned: !props.note.pinned })}
        />
      </div>
    </li>
  );
}

export function Wall(props: { onClose?: () => void; onOpenUrl: (url: string) => void }) {
  let list: HTMLUListElement | undefined;
  let field: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal("");
  onMount(() => void loadStickies());

  const found = createMemo(() => {
    const wanted = query().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const fits = stickies.filter((s) => {
      const from = s.sources.map((p) => `${p.title} ${p.url}`).join(" ");
      const text = `${textOf(s)} ${from} ${projectOf(s) ?? ""}`.toLocaleLowerCase();
      return wanted.every((w) => text.includes(w));
    });
    return [...fits.filter((s) => s.pinned), ...fits.filter((s) => !s.pinned)];
  });
  const current = () => (found().some((s) => s.id === active()) ? active() : found()[0]?.id);

  const focusAt = (at: number) =>
    list?.children[at]?.querySelector<HTMLElement>(".sn-open")?.focus();
  /** The notes are one stop for Tab, and the arrow keys go through them in their order. */
  const keys = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    const id = (e.target as Element).closest<HTMLElement>("[data-note]")?.dataset.note;
    const at = found().findIndex((s) => s.id === id);
    if (at < 0) return;
    const to = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: found().length - 1,
    }[e.key];
    if (e.key === "Delete" && id && !e.repeat) {
      void removeSticky(id).then(() => {
        if (!stickyOf(id)) focusAt(Math.min(at, found().length - 1));
      });
    } else if (to === undefined) return;
    else if (to < 0) field?.focus();
    else focusAt(to);
    e.preventDefault();
  };

  return (
    <section class="nb-library sn-wall" aria-label="Notes">
      <Show when={props.onClose}>
        {(close) => (
          <header class="lib-bar">
            <IconButton icon="close" size={14} label="Hide notebook" onClick={() => close()()} />
          </header>
        )}
      </Show>
      <div class="lib-scroll">
        <div class="lib">
          <header class="lib-head">
            <Button kind="quiet" icon="back" class="sn-back" onClick={() => openPage(null, null)}>
              Notebooks
            </Button>
            <div class="lib-title">
              <h1>Notes</h1>
              <Show when={stickies.length > 0}>
                <Button icon="plus" onClick={newNote}>
                  New note
                </Button>
              </Show>
            </div>
            <Show when={stickies.length > 0}>
              <label class="lib-search">
                <Icon name="search" size={14} />
                <input
                  ref={field}
                  type="text"
                  aria-label="Search notes"
                  placeholder="Search notes"
                  autocomplete="off"
                  spellcheck={false}
                  maxLength={200}
                  value={query()}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query()) {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      focusAt(0);
                    }
                  }}
                />
              </label>
            </Show>
          </header>
          <Show when={loaded() && stickies.length === 0}>
            <div class="sn-none">
              <p>
                Press Sticky note in the bar while you browse or build, and what you write there
                comes to this wall. It keeps the page or project it was written on.
              </p>
              <Button kind="primary" onClick={newNote}>
                Write a note
              </Button>
            </div>
          </Show>
          <Show when={query().trim() && stickies.length > 0 && found().length === 0}>
            <p class="lib-none">No note has these words.</p>
          </Show>
          <p class="ui-hidden" role="status">
            {query().trim() ? `${found().length} notes found` : ""}
          </p>
          <ul ref={list} class="sn-notes" aria-label="Notes" onKeyDown={keys}>
            <For each={found()}>
              {(note) => (
                <Paper
                  note={note}
                  tab={current() === note.id ? 0 : -1}
                  onFocus={() => setActive(note.id)}
                  onOpenUrl={props.onOpenUrl}
                />
              )}
            </For>
          </ul>
        </div>
      </div>
    </section>
  );
}

/** The way to the wall from among the notebooks: the notes on top, and how many there are. */
export function WallDoor(props: { onOpen: () => void }) {
  onMount(() => void loadStickies());
  /** The one that lies on top was changed last. */
  const top = () => stickies.slice(0, 3).reverse();
  return (
    <Show when={stickies.length > 0}>
      <button type="button" class="sn-door" onClick={() => props.onOpen()}>
        <span class="sn-pile" aria-hidden="true">
          <For each={top()}>{(note) => <span data-tint={note.tint}>{nameOfNote(note)}</span>}</For>
        </span>
        <span>
          <strong>Notes</strong>
          <small>{stickies.length === 1 ? "1 note" : `${stickies.length} notes`}</small>
        </span>
      </button>
    </Show>
  );
}
