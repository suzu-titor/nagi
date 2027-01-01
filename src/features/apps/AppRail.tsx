import { createMemo, createSignal, For, Show } from "solid-js";
import type { Side } from "../../lib/prefs/frame";
import { Icon, IconButton, openMenu, useGlide, useListMotion } from "../../ui";
import { saveSection } from "../shell/data";
import { keysOf, type ShortcutId } from "../shell/shortcuts";
import { arrangement } from "../shell/view";
import { AppMark } from "./AppMark";
import { appMenu } from "./menu";
import {
  appById,
  apps,
  live,
  moveApp,
  openId,
  panel,
  removeApp,
  saveApps,
  setShown,
  toggleAdd,
  toggleApp,
  unread,
} from "./state";

/** A mark's height and the gap below it, as apps.css draws them. */
const PITCH = 40;
const DRAG_START = 5;

/** The app's name, with the keys that open it where it has some. */
function titled(name: string, place: number): string {
  const keys = place <= 9 ? keysOf(`app${place}` as ShortcutId) : undefined;
  return keys ? `${name} (${keys})` : name;
}

/** The strip of apps. One Tab stop: arrows move along it, Alt+arrows reorder. */
export function AppRail(props: { side: Side }) {
  let list!: HTMLDivElement;
  // By id, so that changing an app keeps its button, and with it the keyboard.
  const ids = createMemo(() => apps().items.map((app) => app.id));
  const [at, setAt] = createSignal<string>();
  const tabbable = () => {
    const chosen = at();
    return chosen && ids().includes(chosen) ? chosen : (openId() ?? ids()[0]);
  };
  const [said, setSaid] = createSignal("");
  const [drag, setDrag] = createSignal<{ from: number; to: number; by: number }>();
  let dragged = false;

  const button = (id: string) => list.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const focus = (index: number) => {
    const id = ids()[(index + ids().length) % ids().length];
    if (id) button(id)?.focus();
  };
  const reorder = (id: string, to: number) => {
    if (!moveApp(id, to)) return;
    setSaid(`${appById(id)?.title} moved to position ${ids().indexOf(id) + 1} of ${ids().length}`);
    button(id)?.focus();
  };
  const remove = (id: string) => {
    const index = ids().indexOf(id);
    removeApp(id);
    focus(Math.min(index, ids().length - 1));
  };

  const keys = (e: KeyboardEvent, id: string) => {
    const index = ids().indexOf(id);
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (by && e.altKey) reorder(id, index + by);
    else if (by) focus(index + by);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(-1);
    else if (e.key === "Delete") remove(id);
    else return;
    e.preventDefault();
  };

  const press = (e: PointerEvent & { currentTarget: HTMLElement }, id: string) => {
    if (e.button !== 0) return;
    const held = e.currentTarget;
    const from = ids().indexOf(id);
    const start = e.clientY;
    const listening = new AbortController();
    const { signal } = listening;
    // Held from the start, or letting go beside the rail would be heard by nobody.
    held.setPointerCapture?.(e.pointerId);
    held.addEventListener(
      "pointermove",
      (move: PointerEvent) => {
        if (move.buttons === 0) return end(move);
        const by = move.clientY - start;
        if (!drag() && Math.abs(by) < DRAG_START) return;
        const to = Math.max(0, Math.min(ids().length - 1, from + Math.round(by / PITCH)));
        setDrag({ from, to, by });
      },
      { signal },
    );
    const end = (up: Event) => {
      listening.abort();
      const moving = drag();
      setDrag(undefined);
      if (!moving) return;
      // The click that ends a drag is not a choice.
      dragged = true;
      setTimeout(() => {
        dragged = false;
      });
      if (up.type === "pointerup") reorder(id, moving.to);
    };
    held.addEventListener("pointerup", end, { signal });
    held.addEventListener("pointercancel", end, { signal });
    held.addEventListener("lostpointercapture", end, { signal });
  };

  /** Where a mark sits while one is being dragged. */
  const shift = (index: number) => {
    const moving = drag();
    if (!moving) return 0;
    if (index === moving.from) return moving.by;
    if (index > moving.from && index <= moving.to) return -PITCH;
    if (index < moving.from && index >= moving.to) return PITCH;
    return 0;
  };

  const options = (from: HTMLElement) =>
    openMenu(from, "App rail", [
      {
        label: "Rail on the left",
        checked: arrangement().apps === "left",
        onSelect: () => void saveSection("frame", { apps: "left" }),
      },
      {
        label: "Rail on the right",
        checked: arrangement().apps === "right",
        onSelect: () => void saveSection("frame", { apps: "right" }),
      },
      "separator",
      {
        label: "Hide until the mouse is at the edge",
        checked: apps().autoHide,
        onSelect: () => void saveApps({ autoHide: !apps().autoHide }),
      },
      { label: "Hide the app rail", hint: keysOf("appRail"), onSelect: () => setShown(false) },
    ]);

  return (
    <nav class="ap-rail" data-side={props.side} data-region data-drag aria-label="Apps">
      <div
        ref={(el) => {
          list = el;
          useListMotion(() => el);
          useGlide(() => el, openId, ".ap-app[data-current]");
        }}
        hidden={!ids().length}
        class="ap-list"
        role="toolbar"
        aria-label="Your apps"
        aria-orientation="vertical"
        data-sorting={drag() ? "" : undefined}
      >
        <For each={ids()}>
          {(id, index) => {
            const app = () => appById(id);
            const item = () => app() ?? { id, known: null, title: "", icon: null };
            const fresh = () => {
              const known = app();
              return !!known && unread(known);
            };
            const name = () =>
              [
                item().title,
                fresh() ? "something new" : "",
                live[id]?.popped ? "in its own window" : "",
                app()?.muted ? "muted" : "",
              ]
                .filter(Boolean)
                .join(", ");
            return (
              <button
                type="button"
                class="ap-app"
                data-id={id}
                data-current={openId() === id ? "" : undefined}
                data-unread={fresh() ? "" : undefined}
                data-dragging={drag()?.from === index() ? "" : undefined}
                style={{ translate: shift(index()) ? `0 ${shift(index())}px` : undefined }}
                aria-label={name()}
                aria-pressed={openId() === id}
                title={titled(name(), index() + 1)}
                tabIndex={tabbable() === id ? 0 : -1}
                onFocus={() => setAt(id)}
                onClick={() => {
                  if (!dragged) toggleApp(id);
                }}
                onPointerDown={(e) => press(e, id)}
                onKeyDown={(e) => keys(e, id)}
                onContextMenu={(e) => {
                  const known = app();
                  if (known) openMenu(e, known.title, appMenu(known));
                }}
              >
                <AppMark app={item()} />
              </button>
            );
          }}
        </For>
      </div>
      {/* An empty rail says in words what it is for. With apps on it, it speaks for itself. */}
      <Show
        when={ids().length}
        fallback={
          <button
            type="button"
            class="ap-first"
            aria-label="Add an app"
            title="Add an app"
            aria-pressed={panel() === "add"}
            onClick={toggleAdd}
          >
            <Icon name="apps" size={20} />
            Apps
          </button>
        }
      >
        <IconButton
          icon="plus"
          label="Add an app"
          pressed={panel() === "add"}
          onClick={toggleAdd}
        />
        <span class="ap-spacer" />
        <IconButton
          icon="more"
          label="App rail options"
          aria-haspopup="menu"
          onClick={(e) => options(e.currentTarget)}
        />
      </Show>
      <span class="ui-hidden" role="status">
        {said()}
      </span>
    </nav>
  );
}
