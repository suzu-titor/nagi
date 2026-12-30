import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon, type IconName } from "../../ui";

export interface OfferedRow {
  key: string;
  label: string;
  note?: string;
  icon?: IconName;
  checked?: boolean;
}

/**
 * A list that belongs to a message box, which keeps the keyboard: the arrows choose, Enter
 * and Tab take, Escape closes. `look` hears every way the text or the caret can change.
 */
export function useOffered(at: {
  id: string;
  box: () => HTMLTextAreaElement;
  rows: () => readonly OfferedRow[] | null;
  take: (index: number) => void;
  close: () => void;
  look: (typed: boolean) => void;
  leave: () => void;
}) {
  const [now, setNow] = createSignal(0);
  const onKey = (e: KeyboardEvent) => {
    const rows = at.rows();
    if (!rows?.length || e.isComposing || e.altKey || e.ctrlKey || e.shiftKey) return;
    const last = rows.length - 1;
    if (e.key === "ArrowDown") setNow(now() >= last ? 0 : now() + 1);
    else if (e.key === "ArrowUp") setNow(now() === 0 ? last : now() - 1);
    else if (e.key === "Enter" || e.key === "Tab") at.take(now());
    else if (e.key === "Escape") at.close();
    else return;
    // The box itself would send the message, and the surface around it would close.
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  onMount(() => {
    const box = at.box();
    const hears = {
      input: () => at.look(true),
      keydown: onKey,
      click: () => at.look(false),
      blur: () => at.leave(),
    } as const;
    for (const [name, hear] of Object.entries(hears)) {
      box.addEventListener(name, hear as EventListener);
    }
    box.setAttribute("aria-autocomplete", "list");
    onCleanup(() => {
      for (const [name, hear] of Object.entries(hears)) {
        box.removeEventListener(name, hear as EventListener);
      }
    });
  });
  createEffect(() => {
    const box = at.box();
    if (at.rows()?.length) {
      box.setAttribute("aria-controls", at.id);
      box.setAttribute("aria-activedescendant", `${at.id}-${now()}`);
    } else if (box.getAttribute("aria-controls") === at.id) {
      box.removeAttribute("aria-controls");
      box.removeAttribute("aria-activedescendant");
    }
  });
  return { now, first: () => setNow(0) };
}

export function OfferedRows(props: {
  id: string;
  rows: readonly OfferedRow[];
  now: number;
  onTake: (index: number) => void;
}) {
  return (
    <For each={props.rows.map((r) => r.key)}>
      {(key, i) => {
        const row = () => props.rows.find((x) => x.key === key);
        return (
          // biome-ignore lint/a11y/useFocusableInteractive: the message box keeps the keyboard
          // biome-ignore lint/a11y/useKeyWithClickEvents: and hears the keys for the menu
          <div
            id={`${props.id}-${i()}`}
            ref={(el) =>
              createEffect(() => i() === props.now && el.scrollIntoView?.({ block: "nearest" }))
            }
            role="option"
            class="cv-slash-row"
            aria-selected={i() === props.now}
            // Pressing must not take the keyboard from the message box.
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => props.onTake(i())}
          >
            <Show when={row()?.icon}>{(icon) => <Icon name={icon()} size={14} />}</Show>
            <span>{row()?.label}</span>
            <Show when={row()?.note}>
              <small>{row()?.note}</small>
            </Show>
            <Show when={row()?.checked}>
              <Icon name="check" size={14} />
            </Show>
          </div>
        );
      }}
    </For>
  );
}
