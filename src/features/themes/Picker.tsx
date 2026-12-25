import { For, type JSX } from "solid-js";

/**
 * One choice from a row of pictures. Arrow keys move the choice, and Tab leaves the
 * row, as with any set of radio buttons.
 */
export function Picker<T>(props: {
  label: string;
  class?: string;
  items: T[];
  chosen: (item: T) => boolean;
  choose: (item: T) => void;
  name: (item: T) => string;
  children: (item: T) => JSX.Element;
}) {
  let root!: HTMLDivElement;
  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || event.altKey || event.ctrlKey) return;
    const options = [...root.querySelectorAll<HTMLButtonElement>("[role=radio]")];
    const at = options.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const to = (at + step + options.length) % options.length;
    const next = props.items[to];
    if (next === undefined) return;
    options[to]?.focus();
    props.choose(next);
  };
  const anyChosen = () => props.items.some((item) => props.chosen(item));
  return (
    <div
      ref={root}
      class={`th-picker ${props.class ?? ""}`}
      role="radiogroup"
      aria-label={props.label}
      onKeyDown={move}
    >
      <For each={props.items}>
        {(item, index) => (
          // biome-ignore lint/a11y/useSemanticElements: a radio input cannot hold a picture
          <button
            type="button"
            role="radio"
            aria-checked={props.chosen(item)}
            aria-label={props.name(item)}
            title={props.name(item)}
            tabIndex={props.chosen(item) || (!anyChosen() && index() === 0) ? 0 : -1}
            onClick={() => props.choose(item)}
          >
            {props.children(item)}
          </button>
        )}
      </For>
    </div>
  );
}
