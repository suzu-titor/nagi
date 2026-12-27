import { createEffect, For, onMount, Show } from "solid-js";
import { Icon, type IconName } from "./Icon";
import { glide, useGlide } from "./motion";

/** What each control last showed, so one drawn afresh elsewhere can glide on from it. */
const chosen = new Map<string, string>();

export interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

/** A single choice shown as adjoining segments. Arrow keys move the choice. */
export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: Segment<T>[];
  onChange: (value: T) => void;
  /** "float" is the charcoal capsule; "text" is a quiet row of words. */
  look?: "inset" | "float" | "text";
  stacked?: boolean;
  /** A quiet dot on an option, with what it means in words. */
  marks?: Partial<Record<T, string>>;
  /** Something else about an option, such as "away", for its look. The arrow keys pass it by. */
  states?: Partial<Record<T, { is: string; says: string }>>;
  onPress?: (event: PointerEvent & { currentTarget: HTMLElement }, value: T) => void;
  onMenu?: (event: MouseEvent, value: T) => void;
}) {
  let root!: HTMLDivElement;
  useGlide(
    () => root,
    () => props.value,
    '[aria-checked="true"]',
  );
  onMount(() => {
    const option = (value?: string) => root.querySelector<HTMLElement>(`[data-value="${value}"]`);
    const from = option(chosen.get(props.label));
    const to = option(props.value);
    if (from && to && from !== to) glide(from, to);
  });
  createEffect(() => chosen.set(props.label, props.value));
  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    const here = props.options.filter((o) => props.states?.[o.value]?.is !== "away");
    const at = here.findIndex((o) => o.value === props.value);
    const next = here[(at + step + here.length) % here.length];
    if (!next || next.value === props.value) return;
    props.onChange(next.value);
    root.querySelector<HTMLElement>(`[data-value="${next.value}"]`)?.focus();
  };
  return (
    <div
      ref={root}
      class="ui-segmented"
      role="radiogroup"
      aria-label={props.label}
      data-look={props.look ?? "inset"}
      data-stacked={props.stacked ? "" : undefined}
      onKeyDown={move}
    >
      <For each={props.options}>
        {(option) => (
          // biome-ignore lint/a11y/useSemanticElements: a radio input cannot hold an icon and label
          <button
            type="button"
            role="radio"
            data-value={option.value}
            aria-checked={props.value === option.value}
            data-state={props.states?.[option.value]?.is}
            title={props.states?.[option.value]?.says || undefined}
            tabIndex={props.value === option.value ? 0 : -1}
            onPointerDown={(e) => props.onPress?.(e, option.value)}
            onContextMenu={(e) => props.onMenu?.(e, option.value)}
            onClick={() => props.onChange(option.value)}
          >
            <Show when={option.icon}>{(name) => <Icon name={name()} />}</Show>
            <span>{option.label}</span>
            <Show when={props.marks?.[option.value]}>
              {(says) => (
                <i class="ui-segment-mark" title={says()}>
                  <span class="ui-hidden">{says()}</span>
                </i>
              )}
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}
