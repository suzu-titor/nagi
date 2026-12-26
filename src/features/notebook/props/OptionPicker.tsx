import { createMemo, createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import type { Choice, Field, Notebook } from "../../../lib/contracts";
import { Button, Icon } from "../../../ui";
import { find } from "../library/match";
import { addOption, setEditingField } from "./fields";
import { Tag } from "./Tags";
import { byName, LONGEST_NAME, MOST_OPTIONS } from "./values";

/** Chooses among the options of a property, and makes one from what was typed. */
export function OptionPicker(props: {
  book: Notebook;
  field: Field;
  value: string[];
  onPick: (ids: string[]) => void;
  onClose: () => void;
}) {
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  const [adding, setAdding] = createSignal(false);
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  onMount(() => input.focus());

  const many = () => props.field.kind === "choices";
  const found = createMemo(() =>
    query().trim() ? props.field.options.filter((o) => find(o.name, query())) : props.field.options,
  );
  const fresh = () => {
    const name = query().trim();
    if (!name || byName(props.field.options, name)) return "";
    return props.field.options.length < MOST_OPTIONS ? name : "";
  };
  const last = () => found().length - (fresh() ? 0 : 1);
  const at = () => Math.min(active(), last());
  const go = (to: number) => {
    setActive(to > last() ? 0 : to < 0 ? Math.max(0, last()) : to);
    list.children[at()]?.scrollIntoView({ block: "nearest" });
  };

  const pick = (option: Choice) => {
    const has = props.value.includes(option.id);
    const rest = many() ? props.value.filter((v) => v !== option.id) : [];
    props.onPick(has ? rest : [...rest, option.id]);
    if (!many()) props.onClose();
    else {
      setQuery("");
      input.focus();
    }
  };
  const add = async () => {
    const name = fresh();
    if (!name || adding()) return;
    setAdding(true);
    const made = await addOption(props.book, props.field.id, name);
    setAdding(false);
    if (made) pick(made);
  };
  const key = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") go(at() + 1);
    else if (event.key === "ArrowUp") go(at() - 1);
    else if (event.key === "Enter") {
      const option = found()[at()];
      if (option) pick(option);
      else void add();
    } else if (event.key === "Backspace" && !query() && props.value.length) {
      props.onPick(props.value.slice(0, -1));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div class="pp-pick">
      <input
        ref={input}
        role="combobox"
        aria-label={`${props.field.name}: find or add an option`}
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={last() >= 0 ? `${id}-${at()}` : undefined}
        placeholder={props.field.options.length ? "Find or add an option" : "Name the first option"}
        maxLength={LONGEST_NAME}
        value={query()}
        onInput={(e) => {
          setQuery(e.currentTarget.value);
          setActive(0);
        }}
        onKeyDown={key}
      />
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label={props.field.name}
        aria-multiselectable={many()}
        class="pp-options"
      >
        <For each={found()}>
          {(option, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the field above has the keyboard
            <div
              id={`${id}-${i()}`}
              role="option"
              class="pp-option"
              aria-selected={props.value.includes(option.id)}
              data-active={at() === i() ? "" : undefined}
              onPointerMove={() => setActive(i())}
              onClick={() => pick(option)}
            >
              <Tag option={option} />
              <Show when={props.value.includes(option.id)}>
                <Icon name="check" size={14} />
              </Show>
            </div>
          )}
        </For>
        <Show when={fresh()}>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the field above has the keyboard */}
          <div
            id={`${id}-${found().length}`}
            role="option"
            class="pp-option"
            aria-selected={false}
            data-active={at() === found().length ? "" : undefined}
            onPointerMove={() => setActive(found().length)}
            onClick={() => void add()}
          >
            <Icon name="plus" size={14} />
            <span>Add “{fresh()}”</span>
          </div>
        </Show>
      </div>
      <Show when={props.field.options.length}>
        <footer>
          <Show when={props.value.length}>
            <Button
              kind="quiet"
              data-size="small"
              onClick={() => {
                props.onPick([]);
                props.onClose();
              }}
            >
              Clear
            </Button>
          </Show>
          <Button
            kind="quiet"
            data-size="small"
            onClick={() => {
              const { book, field } = props;
              props.onClose();
              setEditingField({ book, field });
            }}
          >
            Edit options…
          </Button>
        </footer>
      </Show>
    </div>
  );
}
