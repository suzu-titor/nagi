/* biome-ignore-all lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: only the rows in sight are drawn, each at its own place, which a table element cannot do. The keyboard goes to what is inside a cell. */
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { Arrangement, Field, FieldKind, Notebook, PageCard } from "../../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu } from "../../../ui";
import { day } from "../library/dates";
import { nameOf } from "../pages";
import { fieldMenu } from "../props/fields";
import { Value } from "../props/Value";
import { MOST_FIELDS } from "../props/values";
import { BUILT_IN } from "./arranging";
import { cardMenu, naming, setNaming, TitleLine } from "./titles";

const WIDTHS: Record<FieldKind, number> = {
  text: 200,
  number: 110,
  date: 130,
  check: 100,
  choice: 140,
  choices: 210,
};
/** Rows drawn above and below what is in sight. */
const SPARE = 8;
const HEAD = "head";
const NEW = "new";

export function Table(props: {
  book: Notebook;
  cards: PageCard[];
  onArrange: (change: Arrangement) => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onNewField: () => void;
}) {
  let box!: HTMLDivElement;
  let probe!: HTMLDivElement;
  const [height, setHeight] = createSignal(36);
  const [room, setRoom] = createSignal(900);
  const [top, setTop] = createSignal(0);
  /** Scrolled sideways, so the names have an edge. */
  const [slid, setSlid] = createSignal(false);
  /** The cell that takes Tab. Arrow keys reach the others. */
  const [active, setActive] = createSignal({ row: "", column: "title" });

  const fieldIds = createMemo(() => props.book.fields.map((f) => f.id));
  const field = (id: string) => props.book.fields.find((f) => f.id === id);
  const canAdd = () => props.book.fields.length < MOST_FIELDS;
  const columns = createMemo(() => ["title", ...fieldIds(), "tags", "tasks", "updated"]);
  const widths = createMemo(() =>
    [
      "var(--al-title)",
      ...props.book.fields.map((f) => `${WIDTHS[f.kind]}px`),
      "160px 90px 120px minmax(44px, 1fr)",
    ].join(" "),
  );

  onMount(() => {
    const measure = () => {
      if (probe.offsetHeight) setHeight(probe.offsetHeight);
      if (box.clientHeight) setRoom(box.clientHeight);
    };
    measure();
    const sized = new ResizeObserver(measure);
    sized.observe(box);
    sized.observe(probe);
    onCleanup(() => sized.disconnect());
  });

  const places = createMemo(() => new Map(props.cards.map((c, i) => [c.id, i])));
  // In steps, so that most scrolling draws nothing new.
  const from = createMemo(() => Math.floor(top() / height() / SPARE) * SPARE - SPARE);
  const drawn = createMemo(() => {
    const to = from() + Math.ceil(room() / height()) + SPARE * 3;
    const list = props.cards.slice(Math.max(0, from()), to);
    // The row with the keyboard stays, or a scroll would take what is being written.
    for (const id of new Set([active().row, naming()])) {
      const at = id ? places().get(id) : undefined;
      if (at === undefined || (at >= from() && at < to)) continue;
      const card = props.cards[at];
      if (card) list.push(card);
    }
    return list;
  });

  const rowOfTab = () => {
    const { row } = active();
    if (row === HEAD || row === NEW || places().has(row)) return row;
    return props.cards[0]?.id ?? NEW;
  };
  const tab = (row: string, column: string) => {
    if (rowOfTab() !== row) return -1;
    return row === NEW || active().column === column ? 0 : -1;
  };
  const cell = (row: string, column: string) =>
    box.querySelector<HTMLElement>(
      `[data-row="${CSS.escape(row)}"] [data-column="${CSS.escape(column)}"]`,
    );
  const goTo = (row: string, column: string) => {
    setActive({ row, column });
    const at = places().get(row);
    if (at !== undefined) {
      const head = probe.offsetHeight;
      const start = at * height();
      if (start < box.scrollTop) box.scrollTop = start;
      else if (start + head * 2 > box.scrollTop + box.clientHeight) {
        box.scrollTop = start + head * 2 - box.clientHeight;
      }
      setTop(box.scrollTop);
    }
    const target = cell(row, row === NEW ? "title" : column);
    const inside = target?.matches("[data-cell]") ? target : target?.querySelector("[data-cell]");
    (inside as HTMLElement | null)?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  /** One cell on or back, and over the end of a row to the next. */
  const step = (row: string, column: string, back: boolean) => {
    const all = columns();
    const at = (places().get(row) ?? 0) * all.length + all.indexOf(column) + (back ? -1 : 1);
    const next = props.cards[Math.floor(at / all.length)];
    if (at >= 0 && next) goTo(next.id, all[at % all.length] as string);
    else goTo(at < 0 ? row : NEW, "title");
  };

  const key = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const target = event.target as HTMLElement;
    // A calendar or a list that hangs from a cell has keys of its own.
    if (!event.currentTarget.contains(target) || !target.matches("[data-cell]")) return;
    const row = target.closest<HTMLElement>("[data-row]")?.dataset.row;
    const column = target.closest<HTMLElement>("[data-column]")?.dataset.column;
    if (!row || !column || event.altKey || event.metaKey) return;
    const last = props.cards.length;
    const at = row === HEAD ? -1 : row === NEW ? last : (places().get(row) ?? 0);
    const all = row === HEAD && canAdd() ? [...columns(), "add"] : columns();
    const goRow = (to: number) => {
      const place = Math.max(-1, Math.min(last, to));
      goTo(
        place < 0 ? HEAD : (props.cards[place]?.id ?? NEW),
        column === "add" ? "updated" : column,
      );
    };
    const goColumn = (to: number) =>
      goTo(row, all[Math.max(0, Math.min(all.length - 1, to))] as string);
    const page = Math.max(1, Math.floor(room() / height()) - 2);
    if (event.key === "ArrowDown") goRow(at + 1);
    else if (event.key === "ArrowUp") goRow(at - 1);
    else if (event.key === "PageDown") goRow(at + page);
    else if (event.key === "PageUp") goRow(Math.max(0, at - page));
    else if (event.key === "ArrowRight") goColumn(all.indexOf(column) + 1);
    else if (event.key === "ArrowLeft") goColumn(all.indexOf(column) - 1);
    else if (event.key === "Home") event.ctrlKey ? goRow(0) : goColumn(0);
    else if (event.key === "End") event.ctrlKey ? goRow(last - 1) : goColumn(all.length - 1);
    else if (event.key === "F2" && places().has(row)) setNaming(row);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  // A row that moves to another place is taken out for a moment, and the keyboard with it.
  createEffect(
    on(
      () => props.cards,
      () => {
        const { row, column } = active();
        if (document.activeElement === document.body && held && places().has(row)) {
          goTo(row, column);
        }
      },
      { defer: true },
    ),
  );
  let held = false;
  const release = (event: PointerEvent) => {
    if (!box.contains(event.target as Node)) held = false;
  };
  addEventListener("pointerdown", release, true);
  onCleanup(() => removeEventListener("pointerdown", release, true));

  const sortable = (id: string): MenuItem[] => {
    const { sort, down } = props.book.arrangement;
    const by = (way: boolean | undefined) => () => props.onArrange({ sort: id, down: way });
    return [
      { label: "Sort up", icon: "up", checked: sort === id && !down, onSelect: by(undefined) },
      { label: "Sort down", icon: "down", checked: sort === id && !!down, onSelect: by(true) },
    ];
  };
  const Head = (p: { id: string; name: string; field?: Field }) => {
    const sorts = () => props.book.arrangement.sort === p.id;
    const down = () => !!props.book.arrangement.down;
    const menu = () => {
      const more = p.field ? ["separator" as const, ...fieldMenu(props.book, p.field, true)] : [];
      return [...sortable(p.id), ...more];
    };
    return (
      <div
        role="columnheader"
        class="al-cell"
        data-column={p.id}
        data-kind={p.field?.kind}
        aria-sort={sorts() ? (down() ? "descending" : "ascending") : undefined}
      >
        <button
          type="button"
          class="al-head"
          data-cell
          tabIndex={tab(HEAD, p.id)}
          aria-haspopup="menu"
          title={p.name}
          onClick={(e) => openMenu(e.currentTarget, p.name, menu())}
          onContextMenu={(e) => openMenu(e, p.name, menu())}
        >
          <span>{p.name}</span>
          <Show when={sorts()}>
            <Icon name={down() ? "down" : "up"} size={12} />
          </Show>
        </button>
      </div>
    );
  };

  const Row = (p: { card: PageCard }) => {
    const { id } = p.card;
    const at = () => places().get(id) ?? 0;
    const menu = () => cardMenu(p.card, props.onOpen);
    return (
      <div
        role="row"
        class="al-row"
        data-row={id}
        aria-rowindex={at() + 2}
        style={{ top: `${at() * height()}px` }}
        onContextMenu={(e) => {
          if (!(e.target as Element).closest("textarea")) openMenu(e, nameOf(p.card), menu());
        }}
      >
        <div role="rowheader" class="al-cell al-title" data-column="title">
          <Show
            when={naming() === id}
            fallback={
              <>
                <button
                  type="button"
                  class="al-open"
                  data-cell
                  data-unnamed={p.card.title.trim() ? undefined : ""}
                  tabIndex={tab(id, "title")}
                  title={nameOf(p.card)}
                  onClick={() => props.onOpen(id)}
                >
                  {nameOf(p.card)}
                </button>
                <IconButton
                  icon="more"
                  label={`More for ${nameOf(p.card)}`}
                  aria-haspopup="menu"
                  tabIndex={-1}
                  onClick={(e) => openMenu(e.currentTarget, nameOf(p.card), menu(), "end")}
                />
              </>
            }
          >
            <TitleLine
              card={p.card}
              onClose={(then) => {
                if (then === "away") return false;
                if (then === "stay") queueMicrotask(() => goTo(id, "title"));
                else step(id, "title", then === "back");
                return true;
              }}
            />
          </Show>
        </div>
        <For each={fieldIds()}>
          {(fieldId) => (
            <Show when={field(fieldId)}>
              {(f) => (
                <div role="gridcell" class="al-cell" data-column={fieldId}>
                  <Value
                    book={props.book}
                    field={f()}
                    card={p.card}
                    tabIndex={tab(id, fieldId)}
                    onTab={(back) => step(id, fieldId, back)}
                  />
                </div>
              )}
            </Show>
          )}
        </For>
        <Plain row={id} column="tags" text={p.card.tags.map((t) => `#${t}`).join(" ")} />
        <Plain
          row={id}
          column="tasks"
          text={p.card.tasks[1] ? `${p.card.tasks[0]} of ${p.card.tasks[1]}` : ""}
        />
        <Plain row={id} column="updated" text={day(p.card.updatedAt)} />
      </div>
    );
  };
  const Plain = (p: { row: string; column: string; text: string }) => (
    <div role="gridcell" class="al-cell" data-column={p.column}>
      <span class="al-plain" data-cell tabIndex={tab(p.row, p.column)} title={p.text || undefined}>
        {p.text}
      </span>
    </div>
  );

  return (
    <div
      ref={box}
      class="al-table"
      role="grid"
      aria-label="All pages"
      aria-rowcount={props.cards.length + 2}
      style={{ "--al-columns": widths() }}
      data-slid={slid() ? "" : undefined}
      onScroll={() => {
        setTop(box.scrollTop);
        setSlid(box.scrollLeft > 0);
      }}
      onKeyDown={key}
      onFocusIn={(e) => {
        held = true;
        const row = e.target.closest<HTMLElement>("[data-row]")?.dataset.row;
        const column = e.target.closest<HTMLElement>("[data-column]")?.dataset.column;
        if (row && column) setActive({ row, column });
      }}
      onFocusOut={(e) => {
        if (e.relatedTarget && !box.contains(e.relatedTarget as Node)) held = false;
      }}
    >
      <div role="row" class="al-row al-heads" data-row={HEAD} aria-rowindex={1}>
        <Head id="title" name={BUILT_IN.title} />
        <For each={fieldIds()}>
          {(id) => (
            <Show when={field(id)}>{(f) => <Head id={id} name={f().name} field={f()} />}</Show>
          )}
        </For>
        <Head id="tags" name={BUILT_IN.tags} />
        <Head id="tasks" name={BUILT_IN.tasks} />
        <Head id="updated" name={BUILT_IN.updated} />
        <Show when={canAdd()}>
          <div role="columnheader" class="al-cell" data-column="add">
            <IconButton
              icon="plus"
              size={14}
              label="Add property"
              data-cell
              tabIndex={tab(HEAD, "add")}
              onClick={() => props.onNewField()}
            />
          </div>
        </Show>
      </div>
      <div role="rowgroup" class="al-rows" style={{ height: `${props.cards.length * height()}px` }}>
        <For each={drawn()}>{(card) => <Row card={card} />}</For>
      </div>
      <div
        ref={probe}
        role="row"
        class="al-row al-last"
        data-row={NEW}
        aria-rowindex={props.cards.length + 2}
      >
        <div role="gridcell" class="al-cell" data-column="title">
          <button
            type="button"
            class="pp-add"
            data-cell
            tabIndex={tab(NEW, "title")}
            onClick={() => props.onNew()}
          >
            <Icon name="plus" size={14} />
            New page
          </button>
        </div>
      </div>
    </div>
  );
}
