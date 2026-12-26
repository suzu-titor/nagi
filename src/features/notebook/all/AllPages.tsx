import {
  batch,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import type { Arrangement, Field, Notebook, PropValue } from "../../../lib/contracts";
import { Button, type MenuItem, openMenu, Segmented } from "../../../ui";
import { cards, cardsProject, loadCards } from "../cards";
import { arrange, newPage, statusField } from "../linked";
import { tell } from "../pages";
import { FieldDialogs } from "../props/FieldDialog";
import { saveField, setEditingField, setValue } from "../props/fields";
import { MOST_FIELDS } from "../props/values";
import { SaveState } from "../SaveState";
import { BUILT_IN, groupOf, inNotebook, matching, sorted, wordsOf } from "./arranging";
import { Board } from "./Board";
import { Table } from "./Table";
import { renamed, setNaming, setRenamed } from "./titles";
import "../props/props.css";
import "./all.css";

/** Every page of a notebook together, as a table or a board. */
export function AllPages(props: { book: Notebook; onOpen: (id: string) => void }) {
  const [query, setQuery] = createSignal("");
  /** Just made here: it stays at the end until something else is asked for. */
  const [fresh, setFresh] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const count = createUniqueId();
  const how = () => props.book.arrangement;
  const board = () => how().view === "board";
  const ready = () => cardsProject() === props.book.workspaceId;

  const load = async () => {
    setFailed(false);
    await loadCards(props.book.workspaceId);
    // A newer request may still be on its way.
    setTimeout(() => setFailed(!ready()), 2_000);
  };
  onCleanup(() => {
    setNaming(null);
    setRenamed(null);
  });
  onMount(() => {
    if (!ready()) void load();
  });

  const all = createMemo(() => inNotebook(cards, props.book.id));
  const filtering = createMemo(() => query().trim() !== "");
  const words = createMemo(() => (filtering() ? wordsOf(all(), props.book.fields) : []));
  const found = createMemo(() => (filtering() ? matching(all(), words(), query()) : all()));
  const shown = createMemo(() => {
    const id = fresh();
    const list = sorted(found(), props.book.fields, how());
    const made = id ? all().find((c) => c.id === id) : undefined;
    return made ? [...list.filter((c) => c.id !== id), made] : list;
  });
  const group = createMemo(() => groupOf(props.book.fields, how()));

  const change = (next: Arrangement) => {
    setFresh(null);
    void arrange(props.book, next);
  };
  const look = (text: string) =>
    batch(() => {
      setFresh(null);
      setQuery(text);
    });

  const add = async (value?: { field: Field; option: PropValue }) => {
    const { workspaceId, id } = props.book;
    try {
      const made = await newPage(props.book);
      if (props.book.id !== id) return;
      batch(() => {
        setFresh(made.id);
        setNaming(made.id);
      });
      if (value) await setValue(workspaceId, made.id, value.field.id, value.option);
      await loadCards(workspaceId);
    } catch (cause) {
      tell(cause, "The page could not be made.");
    }
  };
  const addField = () => setEditingField({ book: props.book, field: null });
  const addStatus = async () => {
    const field = statusField();
    const taken = (name: string) =>
      props.book.fields.some((f) => f.name.toLowerCase() === name.toLowerCase());
    for (let n = 2; taken(field.name); n++) field.name = `Status ${n}`;
    if (await saveField(props.book, null, field)) change({ group: field.id });
  };

  const sortName = () => {
    const { sort } = how();
    if (!sort) return "";
    return (
      BUILT_IN[sort as keyof typeof BUILT_IN] ?? props.book.fields.find((f) => f.id === sort)?.name
    );
  };
  const sortMenu = (event: MouseEvent & { currentTarget: HTMLElement }) => {
    const { sort, down } = how();
    const by = (key: string, label: string): MenuItem => ({
      label,
      checked: sort === key,
      onSelect: () => change({ sort: key }),
    });
    openMenu(
      event.currentTarget,
      "Sort pages",
      [
        {
          label: "Order of the notebook",
          checked: !sortName(),
          onSelect: () => change({ sort: undefined, down: undefined }),
        },
        "separator",
        by("title", BUILT_IN.title),
        ...props.book.fields.map((f) => by(f.id, f.name)),
        by("tags", BUILT_IN.tags),
        by("tasks", BUILT_IN.tasks),
        by("updated", BUILT_IN.updated),
        ...(sortName()
          ? ([
              "separator",
              { label: "Up", checked: !down, onSelect: () => change({ down: undefined }) },
              { label: "Down", checked: !!down, onSelect: () => change({ down: true }) },
            ] satisfies MenuItem[])
          : []),
      ],
      "end",
    );
  };
  const groupMenu = (event: MouseEvent & { currentTarget: HTMLElement }) => {
    const now = group();
    openMenu(
      event.currentTarget,
      "Columns of the board",
      [
        ...props.book.fields
          .filter((f) => f.kind === "choice")
          .map((f) => ({
            label: f.name,
            checked: f.id === now?.id,
            onSelect: () => change({ group: f.id }),
          })),
        "separator",
        {
          label: "Edit columns…",
          icon: "edit",
          onSelect: () => now && setEditingField({ book: props.book, field: now }),
        },
        {
          label: "New property…",
          icon: "plus",
          disabled: props.book.fields.length >= MOST_FIELDS,
          onSelect: addField,
        },
      ],
      "end",
    );
  };

  return (
    <div class="al">
      <header class="al-bar">
        <h1>All pages</h1>
        <Segmented
          label="View"
          value={board() ? "board" : "table"}
          options={[
            { value: "table", label: "Table" },
            { value: "board", label: "Board" },
          ]}
          onChange={(view) => change({ view })}
        />
        <Show when={renamed()}>{(id) => <SaveState noteId={id()} />}</Show>
        <div class="al-tools">
          <span id={count} class="al-count" role="status">
            {filtering() ? `${found().length} of ${all().length}` : ""}
          </span>
          <input
            type="search"
            class="ui-field"
            aria-label="Filter pages"
            aria-describedby={count}
            placeholder="Filter"
            value={query()}
            onInput={(e) => look(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !query()) return;
              e.preventDefault();
              e.stopPropagation();
              look("");
            }}
          />
          <Show when={board() && group()}>
            {(field) => (
              <Button kind="quiet" aria-haspopup="menu" onClick={groupMenu}>
                Columns: {field().name}
              </Button>
            )}
          </Show>
          <Button kind="quiet" aria-haspopup="menu" onClick={sortMenu}>
            {sortName() ? `Sort: ${sortName()}` : "Sort"}
          </Button>
        </div>
      </header>
      <Show when={failed()}>
        <p class="nb-error" role="alert">
          The pages could not be loaded.
          <Button onClick={() => void load()}>Try again</Button>
        </p>
      </Show>
      <Show when={ready()}>
        <Show when={filtering() && !shown().length}>
          <div class="al-nothing" role="status">
            <p>No page has “{query().trim()}” in its title, tags or values.</p>
            <Button onClick={() => look("")}>Clear the filter</Button>
          </div>
        </Show>
        <Show when={!filtering() || shown().length}>
          <Switch>
            <Match when={!board()}>
              <Table
                book={props.book}
                cards={shown()}
                onArrange={change}
                onOpen={props.onOpen}
                onNew={() => void add()}
                onNewField={addField}
              />
            </Match>
            <Match when={group()}>
              {(field) => (
                <Board
                  book={props.book}
                  field={field()}
                  cards={shown()}
                  onOpen={props.onOpen}
                  onNew={(option) => void add(option ? { field: field(), option } : undefined)}
                />
              )}
            </Match>
            <Match when={true}>
              <div class="al-nothing">
                <h2>A board needs a choice to make columns from</h2>
                <p>Status gives you three: To do, Doing and Done. You can change them later.</p>
                <Button kind="primary" onClick={() => void addStatus()}>
                  Add Status
                </Button>
              </div>
            </Match>
          </Switch>
        </Show>
      </Show>
      <FieldDialogs />
    </div>
  );
}
