/**
 * The new tab page: widgets on a grid of twelve columns, a backdrop behind them, and the
 * way in to changing both.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { isLight } from "../../lib/colour";
import { Button, IconButton, reducedMotion } from "../../ui";
import type { ShellController } from "../shell/controller";
import { useSize } from "../shell/parts";
import { useSky } from "../sky";
import { shownTheme } from "../themes/appearance";
import { BackdropLayer, overSky, painted } from "./BackdropLayer";
import { INKS } from "./backdrop";
import { Cell, type Editing } from "./Cell";
import { Page } from "./context";
import { COLUMNS, lift, readingOrder } from "./grid";
import { dropPreview, layout, TITLES, widgets } from "./model";
import { type Part, Tray } from "./Tray";

/** Narrower than this and the grid is one column. The stylesheet says the same. */
const ONE_COLUMN = 620;
/** The gaps between columns and rows, as the stylesheet has them. */
const GAP = 24;
const ROW_GAP = 28;
/** Left free around a widget that was scrolled into sight. */
const CLEAR = 16;

export function NewTab(props: { shell: ShellController; tabId?: string | null }) {
  let root!: HTMLDivElement;
  let wrap!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let customize: HTMLButtonElement | undefined;
  const keys = createUniqueId();
  const size = useSize(() => wrap);
  const view = useSize(() => scroller);
  /** Whole rows in sight at once. The stylesheet makes them as high as a column is wide. */
  const fits = () => {
    const column = (size().width - (COLUMNS - 1) * GAP) / COLUMNS;
    const row = Math.min(80, Math.max(72, column)) + ROW_GAP;
    const above = Math.min(56, Math.max(12, innerHeight * 0.04));
    return Math.floor((view().height - above + ROW_GAP) / row);
  };
  const [editing, setEditing] = createSignal(false);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [part, setPart] = createSignal<Part>("widgets");
  const [said, say] = createSignal("");
  const tabId = () => props.tabId ?? undefined;
  // The page stays for the next new tab, which is not one that is being changed.
  createEffect(on(tabId, () => setEditing(false), { defer: true }));

  const backdrop = () => layout().backdrop;
  const kind = () =>
    backdrop().colors.length || backdrop().kind === "sky" ? backdrop().kind : "theme";
  const sky = useSky(() => kind() === "sky", false);
  const paint = createMemo(() =>
    kind() === "sky" ? overSky(sky) : painted(backdrop(), shownTheme()),
  );
  const ink = () => (kind() === "theme" ? "var(--backdrop-ink)" : paint().ink);
  const inverse = () => {
    if (kind() === "theme") return "var(--surface)";
    return isLight(paint().ink) ? INKS.dark : INKS.light;
  };

  /*
   * Reading order, so Tab goes across and then down. While the page is being changed the
   * order stands still: moving an element would take the keyboard off it.
   */
  const order = createMemo<string[]>((known) => {
    const ids = readingOrder(widgets()).map((w) => w.id);
    if (!editing()) return ids;
    const kept = known.filter((id) => ids.includes(id));
    return [...kept, ...ids.filter((id) => !kept.includes(id))];
  }, []);

  const mode: Editing = {
    get on() {
      return editing();
    },
    get narrow() {
      return size().width < ONE_COLUMN;
    },
    get selected() {
      return selected();
    },
    keys,
    select: (id) => {
      setSelected(id);
      setPart("widget");
    },
    say,
  };

  const chosen = () => widgets().find((w) => w.id === selected());
  /** The tray keeps to the side away from the chosen widget. */
  const side = createMemo(() => {
    const widget = chosen();
    return widget && widget.x + widget.w / 2 > 7 ? "start" : "end";
  });

  const scroll = (top: number) =>
    scroller.scrollTo?.({ top, behavior: reducedMotion() ? "auto" : "smooth" });
  /** Brings a widget to where it can be watched while it changes: in view, clear of the tray. */
  const reveal = (id: string | null) => {
    const cell = root.querySelector(`[data-grab="${id}"]`)?.getBoundingClientRect();
    if (!cell) return;
    const tray = root.querySelector(".nt-tray")?.getBoundingClientRect();
    const page = scroller.getBoundingClientRect();
    const top = page.top + CLEAR;
    const under = tray && tray.left < cell.right && tray.right > cell.left && tray.top > top;
    const bottom = (under ? tray.top : page.bottom) - CLEAR;
    // One that is taller than the room there is starts at the top of it.
    const by = Math.max(0, cell.bottom - bottom);
    scroll(scroller.scrollTop + (cell.top - by < top ? cell.top - top : by));
  };
  // Its options have to be there first: they decide how high the tray stands.
  createEffect(on(selected, (id) => id && requestAnimationFrame(() => reveal(id))));

  const start = () => {
    setPart("widgets");
    setEditing(true);
  };
  const done = () => {
    dropPreview();
    setSelected(null);
    setEditing(false);
    scroll(0);
    queueMicrotask(() => customize?.focus({ preventScroll: true }));
  };
  onCleanup(dropPreview);

  createEffect(
    on(
      order,
      (ids, before) => {
        if (!editing() || !before) return;
        const added = ids.find((id) => !before.includes(id));
        const widget = widgets().find((w) => w.id === added);
        if (widget) {
          say(`${TITLES[widget.kind]} added.`);
          requestAnimationFrame(() => reveal(widget.id));
        } else if (ids.length < before.length) {
          // The one that had the keyboard is gone.
          queueMicrotask(() => {
            if (root.contains(document.activeElement)) return;
            root.querySelector<HTMLElement>(".nt-grab, .nt-done")?.focus();
          });
        }
      },
      { defer: true },
    ),
  );

  const leave = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !editing() || e.defaultPrevented) return;
    e.preventDefault();
    const id = selected();
    if (!id) return done();
    setSelected(null);
    setPart("widgets");
    root.querySelector<HTMLElement>(`[data-grab="${id}"]`)?.focus();
  };

  return (
    <Page.Provider value={{ shell: props.shell, tabId, under: () => paint().under }}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves the changing of the page from anywhere in it */}
      <div
        ref={root}
        class="nt"
        data-backdrop={kind()}
        data-editing={editing() ? "" : undefined}
        data-tray={editing() ? side() : undefined}
        style={{ "--nt-ink": ink(), "--nt-inverse": inverse() }}
        onKeyDown={leave}
      >
        <BackdropLayer backdrop={backdrop()} painted={paint()} sky={sky} />
        <div ref={scroller} class="nt-scroll">
          <div ref={wrap} class="nt-wrap">
            <Show
              when={order().length || editing()}
              fallback={
                <div class="nt-nothing">
                  <p>Nothing is on this page.</p>
                  <Button onClick={start}>Add widgets</Button>
                </div>
              }
            >
              <div class="nt-grid" style={{ "--air": editing() ? 0 : lift(widgets(), fits()) }}>
                <For each={order()}>{(id) => <Cell id={id} editing={mode} />}</For>
              </div>
            </Show>
          </div>
        </div>
        <Show
          when={editing()}
          fallback={
            <IconButton
              ref={(el: HTMLButtonElement) => {
                customize = el;
              }}
              class="ui-float nt-customize"
              icon="edit"
              label="Customize new tab"
              onClick={start}
            />
          }
        >
          <Tray
            part={part()}
            onPart={setPart}
            selected={selected()}
            onSelect={setSelected}
            side={side()}
            onDone={done}
          />
          <p id={keys} class="ui-hidden">
            Arrow keys move. Hold Shift to change the size. Delete removes. Enter shows its options.
          </p>
        </Show>
        <p class="ui-hidden" role="status">
          {said()}
        </p>
      </div>
    </Page.Provider>
  );
}
