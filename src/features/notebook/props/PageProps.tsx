import { createMemo, For, Show } from "solid-js";
import type { Note, Notebook } from "../../../lib/contracts";
import { Icon, openMenu } from "../../../ui";
import { cardOf } from "../cards";
import { FieldDialogs } from "./FieldDialog";
import { fieldMenu, setEditingField } from "./fields";
import { Value } from "./Value";
import { MOST_FIELDS } from "./values";
import "./props.css";

/** The values a page has for the fields of its notebook, under its title. */
export function PageProps(props: { book: Notebook; note: Note }) {
  return (
    <Show when={props.book.fields.length}>
      <section class="pp" aria-label="Properties">
        {/* What is being written belongs to its page, so another page starts afresh. */}
        <Show when={props.note.id} keyed>
          {(id) => <Values book={props.book} id={id} />}
        </Show>
        <Show when={props.book.fields.length < MOST_FIELDS}>
          <button
            type="button"
            class="pp-add"
            onClick={() => setEditingField({ book: props.book, field: null })}
          >
            <Icon name="plus" size={14} />
            Add property
          </button>
        </Show>
        <FieldDialogs />
      </section>
    </Show>
  );
}

function Values(props: { book: Notebook; id: string }) {
  const card = createMemo(() => cardOf(props.id) ?? { id: props.id, props: {} });
  // By id, because every change brings a new list and something may be open in one of them.
  const ids = createMemo(() => props.book.fields.map((f) => f.id));
  return (
    <ul>
      <For each={ids()}>
        {(id) => (
          <Show when={props.book.fields.find((f) => f.id === id)}>
            {(field) => (
              <li>
                <button
                  type="button"
                  class="pp-name"
                  aria-haspopup="menu"
                  title={field().name}
                  onClick={(e) =>
                    openMenu(e.currentTarget, field().name, fieldMenu(props.book, field(), false))
                  }
                >
                  {field().name}
                </button>
                <Value book={props.book} field={field()} card={card()} empty="Empty" />
              </li>
            )}
          </Show>
        )}
      </For>
    </ul>
  );
}
