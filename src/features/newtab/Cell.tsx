/** One widget in its place, and the handle that moves it while the page is being changed. */
import { createMemo, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Widget } from "../../lib/prefs/newtab";
import { IconButton } from "../../ui";
import { shownTheme } from "../themes/appearance";
import { solidEnough } from "./backdrop";
import { usePage } from "./context";
import { moveTo, resizeTo } from "./grid";
import { commit, dropPreview, preview, removeWidget, TITLES, widgets } from "./model";
import { VIEWS } from "./views";

export interface Editing {
  on: boolean;
  /** One column, where only the order can change. */
  narrow: boolean;
  selected: string | null;
  select: (id: string) => void;
  say: (words: string) => void;
  /** The id of the sentence that says which keys work. */
  keys: string;
}

const where = (w: Widget) => `column ${w.x + 1}, row ${w.y + 1}`;
const size = (w: Widget) => `${w.w} wide, ${w.h} high`;

/** Grid squares, from the pixels the pointer has travelled. */
function squares(handle: HTMLElement) {
  const grid = handle.closest<HTMLElement>(".nt-grid");
  const style = grid ? getComputedStyle(grid) : null;
  const gap = Number.parseFloat(style?.columnGap ?? "") || 16;
  const width = ((grid?.clientWidth ?? 1100) + gap) / 12;
  const rowGap = Number.parseFloat(style?.rowGap ?? "") || 28;
  const height = (Number.parseFloat(style?.gridAutoRows ?? "") || 72) + rowGap;
  return (dx: number, dy: number) => [Math.round(dx / width), Math.round(dy / height)] as const;
}

function Handle(props: { widget: Widget; editing: Editing }) {
  const widget = () => props.widget;
  const name = () => TITLES[widget().kind];
  /** Set while the pointer moves it, to stop that move. */
  let cancel: (() => void) | null = null;

  const found = (list: Widget[]) => list.find((w) => w.id === widget().id) as Widget;
  const place = (next: Widget[], said: (w: Widget) => string) => {
    void commit({ widgets: next });
    props.editing.say(said(found(next)));
  };

  const drag = (e: PointerEvent & { currentTarget: HTMLElement }, how: "move" | "resize") => {
    if (e.button !== 0 || props.editing.narrow) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.focus();
    const toSquares = squares(handle);
    const start = found(widgets());
    // Always from where it began, so what gave way comes back.
    const before = widgets();
    let next = before;
    let moved = false;
    const at = { x: e.clientX, y: e.clientY };
    const move = (event: PointerEvent) => {
      const [dx, dy] = toSquares(event.clientX - at.x, event.clientY - at.y);
      moved ||= Math.abs(event.clientX - at.x) + Math.abs(event.clientY - at.y) > 4;
      next =
        how === "move"
          ? moveTo(before, start.id, start.x + dx, start.y + dy)
          : resizeTo(before, start.id, start.w + dx, start.h + dy);
      preview({ widgets: next });
    };
    const end = (keep: boolean) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", lost);
      cancel = null;
      const now = found(next);
      if (
        keep &&
        (now.x !== start.x || now.y !== start.y || now.w !== start.w || now.h !== start.h)
      ) {
        place(next, (w) => `${name()} is at ${where(w)}, ${size(w)}.`);
      } else {
        dropPreview();
        if (keep && !moved) props.editing.select(start.id);
      }
    };
    const up = () => end(true);
    const lost = () => end(false);
    cancel = lost;
    handle.setPointerCapture?.(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", lost);
  };

  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && cancel) {
      e.preventDefault();
      e.stopPropagation();
      return cancel();
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return removeWidget(widget().id);
    }
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      e.key
    ];
    if (!step || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const [dx, dy] = step as [number, number];
    const now = found(widgets());
    if (e.shiftKey) {
      place(
        resizeTo(widgets(), now.id, now.w + dx, now.h + dy),
        (w) => `${name()} is now ${size(w)}.`,
      );
    } else {
      place(
        moveTo(widgets(), now.id, now.x + dx, now.y + dy),
        (w) => `${name()} moved to ${where(w)}.`,
      );
    }
  };

  return (
    <div class="nt-handle" data-selected={props.editing.selected === widget().id ? "" : undefined}>
      <button
        type="button"
        class="nt-grab"
        data-grab={widget().id}
        aria-label={`${name()}, ${where(widget())}, ${size(widget())}`}
        aria-describedby={props.editing.keys}
        aria-pressed={props.editing.selected === widget().id}
        onPointerDown={(e) => drag(e, "move")}
        onKeyDown={keys}
        // A pointer press selects on release. Enter and Space arrive as a click without one.
        onClick={(e) =>
          (e.detail === 0 || props.editing.narrow) && props.editing.select(widget().id)
        }
      />
      <span class="nt-tag" aria-hidden="true">
        {name()}
      </span>
      <IconButton
        class="nt-remove"
        icon="close"
        size={12}
        label={`Remove ${name()}`}
        onClick={() => removeWidget(widget().id)}
      />
      <Show when={!props.editing.narrow}>
        <span class="nt-resize" aria-hidden="true" onPointerDown={(e) => drag(e, "resize")} />
      </Show>
    </div>
  );
}

export function Cell(props: { id: string; editing: Editing }) {
  const page = usePage();
  const widget = createMemo(() => widgets().find((w) => w.id === props.id));
  /** A background the person chose, made solid enough to read on. */
  const fill = () => {
    const theme = shownTheme().colors;
    return solidEnough(widget()?.fill ?? 0, theme.ink, theme.raised, page.under());
  };
  return (
    <Show when={widget()}>
      {(w) => (
        <section
          class="nt-cell"
          data-kind={w().kind}
          data-fill={fill() > 0 ? (fill() >= 0.92 ? "solid" : "part") : undefined}
          aria-label={TITLES[w().kind]}
          style={{
            "--x": w().x + 1,
            "--y": w().y + 1,
            "--w": w().w,
            "--h": w().h,
            "--fill": `${fill() * 100}%`,
          }}
        >
          <div class="nt-widget" inert={props.editing.on}>
            <Dynamic component={VIEWS[w().kind]} widget={w()} />
          </div>
          <Show when={props.editing.on}>
            <Handle widget={w()} editing={props.editing} />
          </Show>
        </section>
      )}
    </Show>
  );
}
