/**
 * The sticky note over whatever is on screen. A page, a video or a terminal beneath goes on: the
 * pages have an opening where the note lies, and nothing here covers more than that.
 */
import { createEffect, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { workspace } from "../../lib/app-state";
import { IconButton, reducedMotion } from "../../ui";
import { duration } from "../../ui/motion";
import { saveStatus } from "../notebook/pages";
import { SaveState } from "../notebook/SaveState";
import {
  bringBack,
  neighbour,
  newNote,
  openNote,
  openWall,
  putAway,
  remember,
  sheet,
  wanted,
} from "./open";
import { Origin, Tints, useTints } from "./parts";
import {
  type Box,
  createFollower,
  fitted,
  LEAST,
  saveBox,
  savedBox,
  unroll,
  usualBox,
} from "./place";
import { removeSticky, type Sheet, stickyOf } from "./state";
import { sameText } from "./words";
import "./sticky.css";

/** The glued edge, which is all there is of a note that is still rolled up. */
const STRIP = 34;
/** How far an arrow key moves or stretches it. */
const STEP = 16;
const view = () => ({ width: innerWidth, height: innerHeight });
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

/** The caret was given this often. */
let given = 0;

function Writing(props: { sheet: Sheet }) {
  let area!: HTMLTextAreaElement;
  createEffect(() => {
    const text = props.sheet.text();
    if (sameText(area.value, text)) return;
    const { selectionStart, selectionEnd } = area;
    const atEnd = selectionEnd === area.value.length;
    area.value = text;
    if (!atEnd) area.setSelectionRange(selectionStart, selectionEnd);
  });
  createEffect(() => {
    const now = wanted();
    // What was passed on before this one was there is for the caret too.
    if (now === given) return;
    given = now;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    area.scrollTop = area.scrollHeight;
  });
  return (
    <textarea
      ref={area}
      class="sn-text"
      aria-label="Note"
      placeholder="Write something down"
      maxLength={200_000}
      onInput={(e) => props.sheet.write(e.currentTarget.value)}
    />
  );
}

function Foot(props: { sheet: Sheet; onOpenUrl: (url: string) => void }) {
  const tints = useTints();
  const note = () => stickyOf(props.sheet.id());
  const failing = () => {
    const id = props.sheet.id();
    return id && ["failed", "refused"].includes(saveStatus(id)) ? id : null;
  };
  const remove = () => {
    const id = props.sheet.id();
    if (!id) return;
    // Another one takes its place, so that there is still something to write on.
    const next = neighbour(1) ?? neighbour(-1);
    void removeSticky(id).then(() => {
      if (stickyOf(id) || sheet() !== props.sheet) return;
      if (next) void openNote({ id: next });
      else putAway();
    });
  };
  return (
    <footer class="sn-foot">
      <Show when={props.sheet.failed()}>
        <p role="alert">This is not saved yet. Nagi tries again as you write.</p>
      </Show>
      <Show when={failing()} keyed>
        {(id) => (
          <p>
            <SaveState noteId={id} />
          </p>
        )}
      </Show>
      <Show
        when={!tints.choosing()}
        fallback={
          <Tints value={props.sheet.tint()} onChoose={props.sheet.paint} onDone={tints.done} />
        }
      >
        <Origin
          source={props.sheet.sources()[0]}
          workspaceId={note()?.workspaceId ?? workspace()?.id}
          onOpenUrl={props.onOpenUrl}
        />
        <button
          ref={tints.ref}
          type="button"
          class="sn-paint"
          aria-label="Change the paper"
          title="Change the paper"
          onClick={tints.open}
        >
          <span />
        </button>
        <IconButton
          icon="trash"
          size={14}
          label="Delete note"
          disabled={!props.sheet.id()}
          onClick={remove}
        />
      </Show>
    </footer>
  );
}

export function StickyNote(props: { onOpenUrl: (url: string) => void }) {
  let root: HTMLElement | undefined;
  /** What is on the screen, which outlasts the note for as long as it takes to peel it off. */
  const [up, setUp] = createSignal<Sheet | null>(null);
  const [down, setDown] = createSignal(0);
  const [size, setSize] = createSignal(view());
  /** Where the person put it. It may not fit there now. */
  const [chosen, setChosen] = createSignal(savedBox());
  const full = () => fitted(chosen() ?? usualBox(size()), size());
  const rolled = (): Box => {
    const box = full();
    return { ...box, height: Math.round(STRIP + (box.height - STRIP) * down()) };
  };
  const [shown, setShown] = createSignal<Box>(untrack(rolled));
  const follower = createFollower(
    setShown,
    // A portal puts its content in place a little later than the first cut.
    () => (root ? Number.parseFloat(getComputedStyle(root).borderTopLeftRadius) || 0 : 0),
  );

  let stop = () => {};
  const roll = (to: 0 | 1) => {
    stop();
    const ms = reducedMotion() ? 0 : duration(to ? "--t-side" : "--t-side-out");
    stop = unroll(untrack(down), to, ms, (part) => {
      setDown(part);
      if (to === 0 && part === 0) {
        follower.end();
        setUp(null);
      }
    });
  };
  createEffect(
    on(sheet, (now, before) => {
      if (now) setUp(now);
      if (now && !before) roll(1);
      if (!now && before) roll(0);
    }),
  );
  createEffect(() => {
    if (up()) follower.to(rolled());
  });
  // Known also after a crash, when nothing was put away.
  createEffect(() => {
    const id = sheet()?.id();
    if (id) remember("last", id);
  });
  onMount(() => {
    const resized = () => setSize(view());
    addEventListener("resize", resized);
    onCleanup(() => removeEventListener("resize", resized));
    void bringBack();
  });
  onCleanup(() => {
    stop();
    follower.end();
  });

  const change = (box: Box) => setChosen(fitted(box, view()));
  const moved = ([dx, dy]: [number, number], from = full()): Box => ({
    ...from,
    x: from.x + dx,
    y: from.y + dy,
  });
  const stretched = ([dx, dy]: [number, number], from = full()): Box => ({
    ...from,
    width: Math.max(LEAST.width, Math.min(from.width + dx, innerWidth - from.x - 8)),
    height: Math.max(LEAST.height, Math.min(from.height + dy, innerHeight - from.y - 8)),
  });
  /** Follows the pointer until it lets go, also over a page, which would get it otherwise. */
  const hold = (e: PointerEvent, to: typeof moved) => {
    if (e.button !== 0) return;
    // The caret stays in the text.
    e.preventDefault();
    const at = e.currentTarget as HTMLElement;
    const from = full();
    const follow = (m: PointerEvent) =>
      change(to([m.clientX - e.clientX, m.clientY - e.clientY], from));
    const end = () => {
      at.removeEventListener("pointermove", follow);
      at.removeEventListener("lostpointercapture", end);
      root?.removeAttribute("data-held");
      saveBox(full());
    };
    at.setPointerCapture(e.pointerId);
    at.addEventListener("pointermove", follow);
    at.addEventListener("lostpointercapture", end);
    root?.setAttribute("data-held", "");
  };
  const nudge = (e: KeyboardEvent, to: typeof moved) => {
    const by = ARROWS[e.key];
    if (!by || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    change(to(by));
    saveBox(full());
  };
  const step = (by: 1 | -1) => {
    const id = neighbour(by);
    if (id) void openNote({ id });
  };

  return (
    <Show when={up()} keyed>
      {(now) => (
        <Portal>
          <section
            ref={root}
            class="sn-note"
            data-tint={now.tint()}
            data-region="note"
            aria-label="Sticky note"
            inert={!sheet()}
            style={{
              left: `${shown().x}px`,
              top: `${shown().y}px`,
              width: `${shown().width}px`,
              height: `${shown().height}px`,
              "--full": `${full().height}px`,
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              putAway();
            }}
          >
            <Writing sheet={now} />
            <header class="sn-strip">
              <IconButton
                icon="back"
                size={14}
                label="Newer note"
                disabled={!neighbour(-1)}
                onClick={() => step(-1)}
              />
              <IconButton
                icon="forward"
                size={14}
                label="Older note"
                disabled={!neighbour(1)}
                onClick={() => step(1)}
              />
              <button
                type="button"
                class="sn-grip"
                aria-label="Move the note with the arrow keys"
                title="Drag to move"
                onPointerDown={(e) => hold(e, moved)}
                onKeyDown={(e) => nudge(e, moved)}
              />
              <IconButton icon="plus" size={14} label="New note" onClick={newNote} />
              <IconButton
                icon="wall"
                size={14}
                label="All notes"
                onClick={() => {
                  // It hangs there with the others, and would only be in their way.
                  putAway();
                  openWall();
                }}
              />
              <IconButton icon="close" size={14} label="Put away" onClick={putAway} />
            </header>
            <Foot sheet={now} onOpenUrl={props.onOpenUrl} />
            <button
              type="button"
              class="sn-corner"
              aria-label="Resize the note with the arrow keys"
              title="Drag to resize"
              onPointerDown={(e) => hold(e, stretched)}
              onKeyDown={(e) => nudge(e, stretched)}
            />
          </section>
        </Portal>
      )}
    </Show>
  );
}
