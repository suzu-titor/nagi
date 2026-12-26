import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { Notebook } from "../../../../lib/contracts";
import { Button, IconButton } from "../../../../ui";
import { cards, cardsProject, loadCards } from "../../cards";
import { count } from "../dates";
import { MiniCover } from "../MiniCover";
import { describe, graphOf } from "./graph";
import { createFinder, step } from "./keys";
import { createScene, type Scene } from "./scene";
import { keepPlaces, layoutFor } from "./settled";
import "./map.css";

/** How many pages before and after the chosen one a screen reader is given. */
const AROUND = 60;
const CLOSER = 1.5;

/**
 * Every page as a light in the colour of its cover, and every link as a line. The canvas is
 * for the eyes and the pointer. The keyboard and screen readers have a list of the same pages.
 */
export function MapView(props: {
  workspaceId: string;
  books: Notebook[];
  onOpen: (notebookId: string, noteId: string) => void;
}) {
  let canvas!: HTMLCanvasElement;
  let water!: HTMLDivElement;
  let scene: Scene | undefined;
  /** What the pointer is on, and what the keyboard is on. */
  const [pointed, setPointed] = createSignal<number | null>(null);
  const [chosen, setChosen] = createSignal(0);
  const [focused, setFocused] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  const known = () => cardsProject() === props.workspaceId;
  const graph = createMemo(() => graphOf(known() ? cards : [], props.books));
  const total = () => graph().lights.length;
  const links = () => graph().ends.length / 2;
  const at = () => Math.min(chosen(), total() - 1);
  const shown = () => pointed() ?? (focused() ? at() : null);
  const light = () => graph().lights[shown() ?? -1];

  const load = async () => {
    setFailed(false);
    await loadCards(props.workspaceId);
    setFailed(!known());
  };
  const open = (place: number) => {
    const page = graph().lights[place];
    if (page) props.onOpen(page.notebookId, page.id);
  };

  onMount(() => {
    if (!known()) void load();
    scene = createScene(canvas, { onPoint: setPointed, onOpen: open });
    const measure = () => scene?.resize(water.clientWidth, water.clientHeight);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(water);
    // A theme is worn by the document, its colours come with a style in the head.
    const repaint = () => scene?.repaint();
    const looks = new MutationObserver(repaint);
    looks.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    looks.observe(document.head, { childList: true, characterData: true, subtree: true });
    void document.fonts?.ready.then(repaint);

    createEffect(
      on([graph, () => props.workspaceId], ([now, project]) => {
        setPointed(null);
        const wide = water.clientWidth / Math.max(water.clientHeight, 1);
        const made = layoutFor(project, now, wide || 1.6);
        scene?.show(now, made);
        onCleanup(() => keepPlaces(project, now, made));
      }),
    );
    createEffect(() => {
      graph();
      const keys = pointed() === null && focused();
      scene?.light(shown(), keys);
    });
    onCleanup(() => {
      sizes.disconnect();
      looks.disconnect();
      scene?.stop();
      scene = undefined;
    });
  });

  const find = createFinder();
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const go = step(event.key, at(), total());
    if (go !== undefined) setChosen(go);
    else if (event.key === "Enter") open(at());
    else if (event.key === "+" || event.key === "=") scene?.zoom(CLOSER);
    else if (event.key === "-") scene?.zoom(1 / CLOSER);
    else {
      const names = graph().lights.map((l) => l.title);
      const found = find(event.key, names, at());
      if (found === undefined) return;
      setChosen(found);
    }
    setPointed(null);
    event.preventDefault();
  };
  const around = createMemo(() => {
    const from = Math.max(at() - AROUND, 0);
    return Array.from({ length: Math.min(at() + AROUND + 1, total()) - from }, (_, n) => from + n);
  });

  const said = () => {
    const near = graph().near[shown() ?? -1]?.length ?? 0;
    return near ? `linked with ${count(near)}` : "no links";
  };

  return (
    <div class="map">
      <Show when={failed()}>
        <p class="lib-none" role="alert">
          The pages could not be read. <Button onClick={() => void load()}>Try again</Button>
        </p>
      </Show>
      <Show when={known() && links() === 0}>
        <div class="map-none">
          <h2>{total() ? "No links yet" : "No pages yet"}</h2>
          <p>
            Type [[ in a page and choose another one. Each page is a light here, and a link joins
            two of them with a line.
          </p>
        </div>
      </Show>
      <div class="map-water" ref={water}>
        <canvas ref={canvas} />
        <Show when={total() > 0}>
          <div
            class="map-list"
            role="listbox"
            tabIndex={0}
            aria-label="Pages on the map"
            aria-activedescendant={`map-page-${at()}`}
            onKeyDown={key}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          >
            <For each={around()}>
              {(place) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the list around it takes the keys
                <div
                  id={`map-page-${place}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={place === at()}
                  aria-setsize={total()}
                  aria-posinset={place + 1}
                  onClick={() => open(place)}
                >
                  {describe(graph(), place)}
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
      <Show when={total() > 0}>
        <footer class="map-foot">
          <p aria-hidden="true">
            <Show
              when={light()}
              fallback={`${count(total())}, ${links() || "no"} ${links() === 1 ? "link" : "links"}`}
            >
              {(page) => (
                <>
                  <MiniCover notebook={page()} width={16} />
                  <strong>{page().title}</strong>
                  <span>
                    {page().book}, {said()}
                  </span>
                </>
              )}
            </Show>
          </p>
          <IconButton icon="minus" label="Zoom out" onClick={() => scene?.zoom(1 / CLOSER)} />
          <IconButton icon="plus" label="Zoom in" onClick={() => scene?.zoom(CLOSER)} />
          <IconButton icon="fit" label="Show the whole map" onClick={() => scene?.all()} />
        </footer>
      </Show>
    </div>
  );
}
