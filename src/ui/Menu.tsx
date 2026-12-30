import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon, type IconName } from "./Icon";
import { type Anchor, type Box, heading, type Point, place, type Spot } from "./menu-place";
import { comesBack, leave } from "./motion";
import { holdOverlay } from "./overlay";
import { createTypeahead } from "./typeahead";

export type MenuItem =
  | "separator"
  | { heading: string }
  /** A value from 0 to 100, set while the menu stays open. */
  | { slider: string; value: number; onInput: (value: number) => void }
  | {
      label: string;
      icon?: IconName;
      /** A dot of this colour in place of an icon: one of the group colours. */
      swatch?: string;
      /** Shortcut or short detail on the right. */
      hint?: string;
      checked?: boolean;
      disabled?: boolean;
      /** It deletes or discards something. */
      danger?: boolean;
      /** A submenu. Choosing the row opens it, and it has no `onSelect` of its own. */
      items?: MenuItem[];
      onSelect?: () => void;
    };

type Row = Extract<MenuItem, { label: string }>;
type Slider = Extract<MenuItem, { slider: string }>;

interface OpenMenu {
  items: MenuItem[];
  label: string;
  anchor: Anchor;
  minWidth: number;
  back: HTMLElement | null;
  /** Opened by a right click: no row is picked until the pointer or a key picks one. */
  quiet: boolean;
  onClose?: () => void;
}

/** A submenu that is open: what it shows and the row it hangs from. */
interface Sub {
  items: MenuItem[];
  label: string;
  row: HTMLElement;
  /** Opened with the keyboard, which goes into it. */
  focus: boolean;
}

const [menu, setMenu] = createSignal<OpenMenu | null>(null);

const inMenu = (el: EventTarget | Element | null | undefined) =>
  el instanceof Element && !!el.closest(".ui-menu:not([data-leaving])");

/**
 * Opens a menu under an element, at the pointer for a context menu, or at a point.
 * `onClose` runs once when it goes away, whether or not something was chosen.
 */
export function openMenu(
  at: HTMLElement | MouseEvent | { x: number; y: number; quiet?: boolean },
  label: string,
  items: MenuItem[],
  align: "start" | "end" = "start",
  onClose?: () => void,
): void {
  const open = menu();
  const active = document.activeElement as HTMLElement | null;
  // One menu taking another's place gives focus back to where it was before both.
  const back = open && inMenu(active) ? open.back : active;
  let anchor: Anchor;
  let minWidth = 0;
  let quiet = false;
  if (at instanceof HTMLElement) {
    anchor = { kind: "under", box: at.getBoundingClientRect(), align };
    if (align === "start") minWidth = Math.min(at.getBoundingClientRect().width, 320);
  } else if (at instanceof MouseEvent) {
    at.preventDefault();
    // The keyboard's menu key reports no pointer position.
    const box = (at.target as HTMLElement).getBoundingClientRect();
    const keyed = at.clientX === 0 && at.clientY === 0;
    quiet = at.button === 2;
    anchor = {
      kind: "point",
      x: keyed ? box.left + 12 : at.clientX,
      y: keyed ? box.bottom : at.clientY,
    };
  } else {
    quiet = !!at.quiet;
    anchor = { kind: "point", x: at.x, y: at.y };
  }
  const before = open?.onClose;
  setMenu({ items, label, anchor, minWidth, back, quiet, onClose });
  before?.();
}

/** `restore` is false when something else has already taken the keyboard. */
export function closeMenu(restore = true): void {
  const open = menu();
  if (!open) return;
  setMenu(null);
  if (restore) open.back?.focus?.({ preventScroll: true });
  open.onClose?.();
}

/** Whether a menu is on screen. */
export const menuOpen = () => menu() !== null;

function labelOf(row: HTMLElement): string {
  return row.querySelector(".ui-menu-label")?.textContent ?? "";
}

function SliderRow(props: { item: Slider; onPointerMove: (row: HTMLElement) => void }) {
  let input!: HTMLInputElement;
  const [value, setValue] = createSignal(props.item.value);
  return (
    <div class="ui-menu-slider" onPointerMove={() => props.onPointerMove(input)}>
      <span class="ui-menu-label">{props.item.slider}</span>
      <input
        ref={input}
        data-row
        type="range"
        min="0"
        max="100"
        step="5"
        value={props.item.value}
        aria-label={props.item.slider}
        aria-valuetext={`${value()}%`}
        style={{ "--at": `${value()}%` }}
        tabIndex={-1}
        // The menu keeps presses from taking the selection, which would hold the thumb still.
        onPointerDown={(e) => e.stopPropagation()}
        onInput={(e) => {
          setValue(e.currentTarget.valueAsNumber);
          props.item.onInput(value());
        }}
      />
      <span class="ui-menu-hint">{value()}%</span>
    </div>
  );
}

/** One list of rows: the menu itself, or a submenu. */
function Panel(props: {
  items: MenuItem[];
  label: string;
  anchor: () => Anchor | null;
  minWidth?: number;
  depth: number;
  focusFirst: boolean;
  /** The row whose submenu is open from this panel. */
  opened: () => HTMLElement | undefined;
  open: (row: HTMLElement, item: Row, focus: boolean) => void;
  /** Closes what hangs from this panel. */
  shut: () => void;
  /** Closes this panel, if it is a submenu, and returns to its row. */
  back: () => void;
  register: (el: HTMLElement) => void;
}) {
  let root!: HTMLDivElement;
  const [spot, setSpot] = createSignal<Spot | null>(null);
  const rows = () => [...root.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)")];
  const typed = createTypeahead(labelOf);
  // The check marks and icons share one column. A menu with neither has none.
  const column = props.items.some(
    (i) => typeof i === "object" && "label" in i && (i.icon || i.swatch || i.checked !== undefined),
  );

  onMount(() => {
    props.register(root);
    if (props.depth === 0) comesBack(root);
    const anchor = props.anchor();
    if (!anchor) return;
    // Not the box on screen, which is smaller while the menu grows into place.
    const size = { width: root.offsetWidth, height: root.offsetHeight };
    const next = place(anchor, size, { width: innerWidth, height: innerHeight });
    setSpot(next);
    root.style.transformOrigin = next.origin;
    if (props.focusFirst) {
      (rows().find((r) => r.getAttribute("aria-checked") === "true") ?? rows()[0] ?? root).focus();
    } else if (props.depth === 0) {
      root.focus({ preventScroll: true });
    }
  });

  onCleanup(() =>
    leave(root, { opacity: 0, scale: "0.97" }, { overlay: props.depth === 0, time: "--t-pop-out" }),
  );

  // Where the pointer was, to tell whether it is on its way to the submenu.
  let last: Point = [0, 0];
  let wait: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(wait));
  const rest = (row: HTMLElement, item?: Row) => {
    clearTimeout(wait);
    // The tone of the row is enough under a pointer. The ring is for the keyboard.
    root.dataset.pointed = "";
    row.focus({ preventScroll: true });
    if (item?.items) {
      if (props.opened() !== row) wait = setTimeout(() => props.open(row, item, false), 90);
    } else if (props.opened()) props.shut();
  };
  const hover = (e: PointerEvent & { currentTarget: HTMLElement }, item: Row) => {
    const row = e.currentTarget;
    const now: Point = [e.clientX, e.clientY];
    const was = last;
    last = now;
    const held = props.opened();
    if (held && held !== row) {
      const sub = root.parentElement?.querySelector<HTMLElement>(
        `.ui-menu[data-depth="${props.depth + 1}"]:not([data-leaving])`,
      );
      if (sub && heading(was, now, sub.getBoundingClientRect() as Box)) {
        clearTimeout(wait);
        wait = setTimeout(() => rest(row, item), 300);
        return;
      }
    }
    rest(row, item);
  };

  const key = (e: KeyboardEvent) => {
    if (e.key === "Control" || e.key === "Shift" || e.key === "Alt" || e.key === "Meta") return;
    delete root.dataset.pointed;
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => list[(i + list.length) % list.length]?.focus();
    const on = document.activeElement as HTMLElement;
    if (e.ctrlKey || e.metaKey) {
      // A shortcut of Nagi's own: the menu gives way to it.
      closeMenu();
      return;
    }
    // Up and down leave a slider. Every other key of its own moves it.
    if (on instanceof HTMLInputElement && /^(ArrowLeft|ArrowRight|Home|End|Page.*)$/.test(e.key)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") props.depth ? props.back() : closeMenu();
    else if (e.key === "Tab" || e.key === "Alt") closeMenu();
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
    else if (e.key === "Home" || e.key === "PageUp") go(0);
    else if (e.key === "End" || e.key === "PageDown") go(-1);
    else if (e.key === "ArrowRight") {
      if (on.getAttribute("aria-haspopup")) on.click();
    } else if (e.key === "ArrowLeft") {
      if (props.depth) props.back();
    } else if (typed(e.key, list, at)) {
      // Taken by type-ahead.
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={root}
      class="ui-menu"
      role="menu"
      aria-label={props.label}
      tabIndex={-1}
      data-depth={props.depth}
      data-bare={column ? undefined : ""}
      style={{
        left: `${spot()?.x ?? 0}px`,
        top: `${spot()?.y ?? 0}px`,
        "max-height": spot()?.maxHeight === undefined ? undefined : `${spot()?.maxHeight}px`,
        "min-width": props.minWidth ? `${props.minWidth}px` : undefined,
      }}
      onKeyDown={key}
      onScroll={() => props.shut()}
      // The menu must not take the selection from the text it acts on.
      onPointerDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <For each={props.items}>
        {(item) => {
          if (item === "separator") return <hr />;
          if ("heading" in item) return <div class="ui-menu-heading">{item.heading}</div>;
          if ("slider" in item) return <SliderRow item={item} onPointerMove={(row) => rest(row)} />;
          let row!: HTMLButtonElement;
          return (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: checked rows are menuitemradio
            <button
              ref={row}
              type="button"
              data-row
              data-danger={item.danger ? "" : undefined}
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              aria-haspopup={item.items ? "menu" : undefined}
              aria-expanded={item.items ? !!props.opened() && props.opened() === row : undefined}
              disabled={item.disabled}
              tabIndex={-1}
              onPointerMove={(e) => hover(e, item)}
              onClick={(e) => {
                if (item.items) {
                  clearTimeout(wait);
                  props.open(row, item, e.detail === 0);
                  return;
                }
                closeMenu();
                item.onSelect?.();
              }}
            >
              <Show when={column}>
                <span class="ui-menu-icon">
                  <Show when={item.checked && !item.swatch ? "check" : item.icon}>
                    {(name) => <Icon name={name() as IconName} />}
                  </Show>
                  <Show when={item.swatch}>
                    <span class="ui-menu-swatch" data-color={item.swatch} />
                  </Show>
                </span>
              </Show>
              <span class="ui-menu-label">{item.label}</span>
              <Show when={item.hint}>
                <span class="ui-menu-hint">{item.hint}</span>
              </Show>
              <Show when={item.items}>
                <span class="ui-menu-more">
                  <Icon name="right" size={14} />
                </span>
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}

function MenuSurface(props: { menu: OpenMenu }) {
  holdOverlay();
  const panels: HTMLElement[] = [];
  const [subs, setSubs] = createSignal<Sub[]>([]);

  const shut = (depth: number) => {
    if (subs().length > depth) setSubs(subs().slice(0, depth));
  };
  const open = (depth: number, row: HTMLElement, item: Row, focus: boolean) => {
    const held = subs()[depth];
    if (held?.row === row) {
      if (focus) {
        panels[depth + 1]?.querySelector<HTMLElement>("[data-row]:not(:disabled)")?.focus();
      }
      return;
    }
    setSubs([
      ...subs().slice(0, depth),
      { items: item.items ?? [], label: item.label, row, focus },
    ]);
  };
  const back = (depth: number) => {
    const row = subs()[depth - 1]?.row;
    row?.focus({ preventScroll: true });
    shut(depth - 1);
  };

  onMount(() => {
    const outside = (e: Event) => {
      if (!inMenu(e.target)) closeMenu();
    };
    // Another app or a page taking focus also dismisses the menu, and keeps it.
    const lost = () => closeMenu(false);
    const resized = () => closeMenu();
    addEventListener("pointerdown", outside, true);
    addEventListener("wheel", outside, { capture: true, passive: true });
    addEventListener("blur", lost);
    addEventListener("resize", resized);
    onCleanup(() => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("wheel", outside, true);
      removeEventListener("blur", lost);
      removeEventListener("resize", resized);
    });
  });

  return (
    <>
      <Panel
        items={props.menu.items}
        label={props.menu.label}
        anchor={() => props.menu.anchor}
        minWidth={props.menu.minWidth}
        depth={0}
        focusFirst={!props.menu.quiet}
        opened={() => subs()[0]?.row}
        open={(row, item, focus) => open(0, row, item, focus)}
        shut={() => shut(0)}
        back={() => {}}
        register={(el) => {
          panels[0] = el;
        }}
      />
      <For each={subs()}>
        {(sub, i) => (
          <Panel
            items={sub.items}
            label={sub.label}
            anchor={() => {
              const panel = panels[i()];
              return panel
                ? {
                    kind: "beside",
                    row: sub.row.getBoundingClientRect(),
                    panel: panel.getBoundingClientRect(),
                  }
                : null;
            }}
            depth={i() + 1}
            focusFirst={sub.focus}
            opened={() => subs()[i() + 1]?.row}
            open={(row, item, focus) => open(i() + 1, row, item, focus)}
            shut={() => shut(i() + 1)}
            back={() => back(i() + 1)}
            register={(el) => {
              panels[i() + 1] = el;
            }}
          />
        )}
      </For>
    </>
  );
}

export function MenuHost() {
  return (
    <Show when={menu()} keyed>
      {(open) => <MenuSurface menu={open} />}
    </Show>
  );
}
