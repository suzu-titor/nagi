import { createMemo, createSignal, For, on, Show } from "solid-js";
import type { Choice, Field, Notebook, PageCard } from "../../../lib/contracts";
import { Icon, IconButton, type MenuItem, openMenu, play } from "../../../ui";
import { dragPage } from "../Contents";
import { setProp } from "../linked";
import { nameOf, pages } from "../pages";
import { Tag, Tags } from "../props/Tags";
import { chosen, hasOptions, read, says } from "../props/values";
import { type Column, columnsOf, NONE } from "./arranging";
import { cardMenu, naming, setNaming, TitleLine } from "./titles";

/** Cards drawn in a column at first, and more of them on the way down. */
const STEP = 40;

/** The pages of a notebook in columns, one for each option of a property. */
export function Board(props: {
  book: Notebook;
  field: Field;
  cards: PageCard[];
  onOpen: (id: string) => void;
  /** A new page with this option, or with none. */
  onNew: (option: string | null) => void;
}) {
  let root!: HTMLDivElement;
  const [active, setActive] = createSignal<string | null>(null);
  const [dragged, setDragged] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<string | null>(null);
  const [said, setSaid] = createSignal("");
  const [most, setMost] = createSignal<Record<string, number>>({});

  /** Pages without a value come first when there are some, and it stays so while cards move. */
  const noneLast = createMemo(
    on(
      () => props.field.id,
      () => !columnsOf(props.cards, props.field)[0]?.cards.length,
    ),
  );
  const columns = createMemo(() => columnsOf(props.cards, props.field, noneLast()));
  const ids = createMemo(() => columns().map((c) => c.id));
  const nameOfColumn = (option: Choice | null) => option?.name ?? `No ${props.field.name}`;
  const placeOf = (id: string) => {
    for (const [column, { cards }] of columns().entries()) {
      const at = cards.findIndex((c) => c.id === id);
      if (at >= 0) return { column, at };
    }
    return null;
  };
  const stop = createMemo(() => {
    const id = active();
    if (id && placeOf(id)) return id;
    return columns().find((c) => c.cards.length)?.cards[0]?.id;
  });

  const drawnIn = (column: Column) => most()[column.id] ?? STEP;
  /** One that is being named further down is there too, without the cards in between. */
  const drawnCards = (column: Column) => {
    const at = column.cards.findIndex((c) => c.id === naming());
    const first = column.cards.slice(0, drawnIn(column));
    return at >= first.length ? [...first, column.cards[at] as PageCard] : first;
  };
  const drawTo = (column: Column, count: number) => {
    if (count > drawnIn(column)) setMost({ ...most(), [column.id]: count });
  };
  const cardEl = (id: string) => root.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
  const focusCard = (id: string) => {
    const place = placeOf(id);
    const column = place && columns()[place.column];
    if (!column) return;
    drawTo(column, place.at + STEP);
    setActive(id);
    const card = cardEl(id);
    card?.querySelector<HTMLElement>(".al-open")?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const move = (id: string, to: Column | undefined) => {
    const place = placeOf(id);
    if (!to || !place || columns()[place.column]?.id === to.id) return;
    void setProp({ id }, props.field.id, to.id === NONE ? null : to.id);
    setSaid(`Moved to ${nameOfColumn(to.option)}`);
    focusCard(id);
    const card = cardEl(id);
    if (card) play(card, [{ opacity: 0, translate: "0 6px" }, { opacity: 1 }], "--t-tab");
  };

  const key = (event: KeyboardEvent, card: PageCard) => {
    const place = placeOf(card.id);
    const list = place && columns()[place.column];
    if (!list || event.altKey || event.metaKey) return;
    const side = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (event.key === "F2") setNaming(card.id);
    else if (event.ctrlKey || event.shiftKey) {
      // Alt and an arrow sideways already mean back and forward.
      if (!side || !event.ctrlKey || !event.shiftKey) return;
      move(card.id, columns()[place.column + side]);
    } else if (side) {
      // Over empty columns to the next one with a card, as level as it can be.
      let next = place.column + side;
      while (columns()[next] && !columns()[next]?.cards.length) next += side;
      const cards = columns()[next]?.cards;
      const to = cards?.[Math.min(place.at, cards.length - 1)];
      if (to) focusCard(to.id);
    } else {
      const last = list.cards.length - 1;
      const to = { ArrowUp: place.at - 1, ArrowDown: place.at + 1, Home: 0, End: last }[event.key];
      if (to === undefined) return;
      const next = list.cards[to];
      if (next) focusCard(next.id);
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const menu = (card: PageCard) => {
    const at = placeOf(card.id)?.column;
    const items: MenuItem[] = columns().map((column, i) => ({
      label: nameOfColumn(column.option),
      checked: i === at,
      hint: i + 1 === at ? "Ctrl+Shift+Left" : i - 1 === at ? "Ctrl+Shift+Right" : undefined,
      onSelect: () =>
        move(
          card.id,
          columns().find((c) => c.id === column.id),
        ),
    }));
    return cardMenu(card, props.onOpen, [{ label: "Move to", icon: "forward", items }]);
  };
  const end = () => {
    setDragged(null);
    setOver(null);
  };

  const Card = (p: { card: PageCard }) => {
    const { id } = p.card;
    return (
      <li
        class="al-card"
        data-card={id}
        data-lifted={dragged() === id ? "" : undefined}
        draggable={naming() !== id}
        onDragStart={(e) => {
          const page = pages.find((n) => n.id === id);
          if (page) dragPage(e, page);
          // Changing the card in this handler can cancel the drag.
          setTimeout(() => setDragged(id));
        }}
        onDragEnd={end}
        onContextMenu={(e) => {
          if (!(e.target as Element).closest("textarea")) openMenu(e, nameOf(p.card), menu(p.card));
        }}
      >
        <Show
          when={naming() === id}
          fallback={
            <button
              type="button"
              class="al-open"
              data-unnamed={p.card.title.trim() ? undefined : ""}
              tabIndex={stop() === id ? 0 : -1}
              aria-keyshortcuts="Control+Shift+ArrowLeft Control+Shift+ArrowRight"
              onFocus={() => setActive(id)}
              onKeyDown={(e) => key(e, p.card)}
              onClick={() => props.onOpen(id)}
            >
              {nameOf(p.card)}
            </button>
          }
        >
          <TitleLine
            card={p.card}
            onClose={(then) => {
              if (then === "away") return false;
              queueMicrotask(() => focusCard(id));
              return true;
            }}
          />
        </Show>
        <Facts card={p.card} />
        <Show when={naming() !== id}>
          <IconButton
            icon="more"
            label={`More for ${nameOf(p.card)}`}
            aria-haspopup="menu"
            tabIndex={-1}
            onClick={(e) => openMenu(e.currentTarget, nameOf(p.card), menu(p.card), "end")}
          />
        </Show>
      </li>
    );
  };

  /** What else is known about a page. What it lacks is not mentioned. */
  const Facts = (p: { card: PageCard }) => {
    const facts = createMemo(() =>
      props.book.fields.flatMap((field) => {
        const value = field.id === props.field.id ? undefined : read(field, p.card.props[field.id]);
        return value === undefined ? [] : [{ field, value }];
      }),
    );
    const [done, tasks] = [() => p.card.tasks[0], () => p.card.tasks[1]];
    return (
      <Show when={facts().length || p.card.tags.length || tasks()}>
        <div class="al-facts">
          <For each={facts()}>
            {({ field, value }) => (
              <Show
                when={hasOptions(field.kind)}
                fallback={
                  <span title={field.name} data-kind={field.kind}>
                    <Show when={field.kind === "check"}>
                      <Icon name="check" size={12} />
                    </Show>
                    {field.kind === "check"
                      ? field.name
                      : field.kind === "number"
                        ? `${field.name} ${says(field, value)}`
                        : says(field, value)}
                  </span>
                }
              >
                <Tags options={chosen(field, value)} />
              </Show>
            )}
          </For>
          <Show when={p.card.tags.length}>
            <span>{p.card.tags.map((t) => `#${t}`).join(" ")}</span>
          </Show>
          <Show when={tasks()}>
            <span>
              {done()} of {tasks()} {tasks() === 1 ? "task" : "tasks"}
            </span>
          </Show>
        </div>
      </Show>
    );
  };

  return (
    <div class="al-board" ref={root}>
      <For each={ids()}>
        {(id) => (
          <Show when={columns().find((c) => c.id === id)}>
            {(column) => (
              <section
                class="al-column"
                aria-label={nameOfColumn(column().option)}
                data-column={id}
                data-over={over() === id ? "" : undefined}
                onDragOver={(e) => {
                  if (!dragged()) return;
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                  setOver(id);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
                }}
                onDrop={(e) => {
                  const card = dragged();
                  if (!card) return;
                  e.preventDefault();
                  end();
                  move(card, column());
                }}
              >
                <h2>
                  <Show
                    when={column().option}
                    fallback={<span class="al-none">{nameOfColumn(null)}</span>}
                  >
                    {(option) => <Tag option={option()} />}
                  </Show>
                  <span class="al-many">{column().cards.length}</span>
                </h2>
                <ul
                  onScroll={(e) => {
                    const { scrollTop, clientHeight, scrollHeight } = e.currentTarget;
                    if (scrollHeight - scrollTop - clientHeight > clientHeight) return;
                    const more = drawnIn(column()) + STEP;
                    if (more - STEP < column().cards.length) drawTo(column(), more);
                  }}
                >
                  <For each={drawnCards(column())}>{(card) => <Card card={card} />}</For>
                </ul>
                <button
                  type="button"
                  class="pp-add"
                  aria-label={`New page in ${nameOfColumn(column().option)}`}
                  onClick={() => props.onNew(column().option?.id ?? null)}
                >
                  <Icon name="plus" size={14} />
                  New page
                </button>
              </section>
            )}
          </Show>
        )}
      </For>
      <span class="ui-hidden" role="status">
        {said()}
      </span>
    </div>
  );
}
