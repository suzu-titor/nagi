import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon, type IconName } from "./Icon";
import { leave } from "./motion";
import { holdOverlay } from "./overlay";

export type MenuItem =
  | "separator"
  | { heading: string }
  | {
      label: string;
      icon?: IconName;
      /** Shortcut or short detail on the right. */
      hint?: string;
      checked?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };

interface OpenMenu {
  items: MenuItem[];
  label: string;
  x: number;
  y: number;
  /** Where it ends instead, when there is no room for it below. */
  above: number;
  /** Right edge to align to when the menu belongs to a button near the edge. */
  right?: number;
  minWidth: number;
  back: HTMLElement | null;
}

const [menu, setMenu] = createSignal<OpenMenu | null>(null);

/** Opens a menu under an element, or at the pointer for a context menu. */
export function openMenu(
  at: HTMLElement | MouseEvent,
  label: string,
  items: MenuItem[],
  align: "start" | "end" = "start",
): void {
  const back = document.activeElement as HTMLElement | null;
  if (at instanceof HTMLElement) {
    const box = at.getBoundingClientRect();
    setMenu({
      items,
      label,
      back,
      x: box.left,
      y: box.bottom + 6,
      above: box.top - 6,
      right: align === "end" ? box.right : undefined,
      minWidth: align === "start" ? Math.min(box.width, 320) : 0,
    });
  } else {
    at.preventDefault();
    // The keyboard's menu key reports no pointer position.
    const box = (at.target as HTMLElement).getBoundingClientRect();
    const keyed = at.clientX === 0 && at.clientY === 0;
    setMenu({
      items,
      label,
      back,
      x: keyed ? box.left + 12 : at.clientX,
      y: keyed ? box.bottom : at.clientY,
      above: keyed ? box.top : at.clientY,
      minWidth: 0,
    });
  }
}

export function closeMenu(): void {
  const open = menu();
  setMenu(null);
  open?.back?.focus?.({ preventScroll: true });
}

function MenuSurface(props: { menu: OpenMenu }) {
  holdOverlay();
  let root!: HTMLDivElement;
  const [spot, setSpot] = createSignal<{ x: number; y: number } | null>(null);
  const rows = () => [...root.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)")];

  onMount(() => {
    // Not the box on screen, which is smaller while the menu grows into place.
    const box = { width: root.offsetWidth, height: root.offsetHeight };
    const x = props.menu.right === undefined ? props.menu.x : props.menu.right - box.width;
    const lowest = innerHeight - box.height - 8;
    // Over the button rather than on top of it. Only a menu too long for both sides covers it.
    const up = props.menu.y > lowest && props.menu.above - box.height >= 8;
    const at = {
      x: Math.max(8, Math.min(x, innerWidth - box.width - 8)),
      y: up ? props.menu.above - box.height : Math.max(8, Math.min(props.menu.y, lowest)),
    };
    setSpot(at);
    // It grows out of the button or the pointer, wherever it had to be put.
    root.style.transformOrigin = `${(props.menu.right ?? props.menu.x) - at.x}px ${(up ? props.menu.above : props.menu.y) - at.y}px`;
    (rows().find((r) => r.getAttribute("aria-checked") === "true") ?? rows()[0])?.focus();
    const outside = (e: Event) => {
      if (!root.contains(e.target as Node)) closeMenu();
    };
    // The page or another app taking focus also dismisses the menu.
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", closeMenu);
    addEventListener("resize", closeMenu);
    onCleanup(() => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", closeMenu);
      removeEventListener("resize", closeMenu);
    });
  });

  onCleanup(() => leave(root, { opacity: 0, scale: "0.97" }, { overlay: true }));

  const key = (e: KeyboardEvent) => {
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (e.key === "Escape" || e.key === "Tab") closeMenu();
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey) {
      const start = e.key.toLowerCase();
      const after = [...list.slice(at + 1), ...list.slice(0, at + 1)];
      after.find((r) => r.textContent?.trim().toLowerCase().startsWith(start))?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={root}
      class="ui-menu"
      role="menu"
      aria-label={props.menu.label}
      tabIndex={-1}
      style={{
        left: `${spot()?.x ?? 0}px`,
        top: `${spot()?.y ?? 0}px`,
        "min-width": props.menu.minWidth ? `${props.menu.minWidth}px` : undefined,
      }}
      onKeyDown={key}
    >
      <For each={props.menu.items}>
        {(item) => {
          if (item === "separator") return <hr />;
          if ("heading" in item) return <div class="ui-menu-heading">{item.heading}</div>;
          return (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: checked rows are menuitemradio
            <button
              type="button"
              data-row
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              disabled={item.disabled}
              tabIndex={-1}
              onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
              onClick={() => {
                closeMenu();
                item.onSelect();
              }}
            >
              <span class="ui-menu-icon">
                <Show when={item.checked ? "check" : item.icon}>
                  {(name) => <Icon name={name() as IconName} />}
                </Show>
              </span>
              <span class="ui-menu-label">{item.label}</span>
              <Show when={item.hint}>
                <span class="ui-menu-hint">{item.hint}</span>
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}

export function MenuHost() {
  return (
    <Show when={menu()} keyed>
      {(open) => <MenuSurface menu={open} />}
    </Show>
  );
}
