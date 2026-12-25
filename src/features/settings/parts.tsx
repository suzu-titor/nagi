import { createUniqueId, For, type JSX, Show } from "solid-js";

/**
 * The rows every settings section is made of. A row names one thing, says what it does
 * only where the name does not, and applies at once. The search in Settings reads the
 * names, notes and `also` words from the page, so a row needs nothing else to be found.
 */
export function Row(props: {
  label: string;
  note?: JSX.Element;
  /** Other words someone may look for, such as "dark mode". */
  also?: string;
  for?: string;
  /** Puts the control below, at full width. */
  wide?: boolean;
  children: JSX.Element;
}) {
  return (
    <div
      class="st-row"
      data-setting={`${props.label} ${props.also ?? ""}`}
      data-wide={props.wide ? "" : undefined}
    >
      <div class="st-name">
        <Show when={props.for} fallback={<span>{props.label}</span>}>
          <label for={props.for}>{props.label}</label>
        </Show>
        <Show when={props.note}>
          <p>{props.note}</p>
        </Show>
      </div>
      <div class="st-control">{props.children}</div>
    </div>
  );
}

export function Group(props: { title: string; note?: JSX.Element; children: JSX.Element }) {
  const id = createUniqueId();
  return (
    <section class="st-group" aria-labelledby={id}>
      <h3 id={id}>{props.title}</h3>
      <Show when={props.note}>
        <p class="st-note">{props.note}</p>
      </Show>
      {props.children}
    </section>
  );
}

export function Toggle(props: {
  label: string;
  note?: JSX.Element;
  also?: string;
  on: boolean;
  disabled?: boolean;
  set: (on: boolean) => void;
}) {
  const id = createUniqueId();
  return (
    <Row label={props.label} note={props.note} also={props.also} for={id}>
      <input
        id={id}
        class="ui-switch"
        type="checkbox"
        role="switch"
        disabled={props.disabled}
        checked={props.on}
        aria-checked={props.on}
        onChange={(e) => props.set(e.currentTarget.checked)}
      />
    </Row>
  );
}

export function Choice<T extends string | number>(props: {
  label: string;
  note?: JSX.Element;
  also?: string;
  value: T;
  options: readonly { value: T; label: string }[];
  set: (value: T) => void;
}) {
  const id = createUniqueId();
  return (
    <Row label={props.label} note={props.note} also={props.also} for={id}>
      <select
        id={id}
        class="ui-select"
        onChange={(e) => {
          const chosen = props.options[e.currentTarget.selectedIndex];
          if (chosen) props.set(chosen.value);
        }}
      >
        <For each={props.options}>
          {(o) => <option selected={o.value === props.value}>{o.label}</option>}
        </For>
      </select>
    </Row>
  );
}

export function Slider(props: {
  label: string;
  note?: JSX.Element;
  also?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value in words, such as "110%". */
  shown: string;
  /** While dragging, for a live preview. `set` saves. */
  preview?: (value: number) => void;
  set: (value: number) => void;
}) {
  const id = createUniqueId();
  return (
    <Row label={props.label} note={props.note} also={props.also} for={id}>
      <input
        id={id}
        class="ui-slider"
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        aria-valuetext={props.shown}
        onInput={(e) => props.preview?.(e.currentTarget.valueAsNumber)}
        onChange={(e) => props.set(e.currentTarget.valueAsNumber)}
      />
      <output for={id} class="st-value">
        {props.shown}
      </output>
    </Row>
  );
}
