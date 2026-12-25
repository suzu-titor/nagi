import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import type { Highlight, ResearchSource } from "../../lib/commands/research";
import type { PageBlock } from "../../lib/contracts";
import { lastColor, MarkBar, type Marking, mark } from "./MarkBar";
import { placeOf, segments, wholeBlock, wordsAt } from "./passages";
import { setSpot, spot } from "./place";
import { highlights, textOf } from "./state";

/** How far each source was read, for as long as Nagi is open. */
const scrolls = new Map<string, number>();

/**
 * The text of a source as it was kept, with its highlights. Every block holds exactly its
 * own characters, so a place in it is a number of characters.
 */
export function KeptText(props: { source: ResearchSource; scroller: () => HTMLElement }) {
  let root!: HTMLElement;
  const keysId = createUniqueId();
  const [marking, setMarking] = createSignal<Marking | null>(null);
  /** What the bar is about, or was until it closed: it still saves its note while it leaves. */
  const barred = createMemo<Marking | null>((before) => marking() ?? before, null);
  const [byKeys, setByKeys] = createSignal(false);
  /** The paragraph that the keyboard is at. */
  const [at, setAt] = createSignal(-1);
  const [blocks] = createResource(
    () => ({ id: props.source.id, capturedAt: props.source.capturedAt }),
    ({ id }) => textOf(id, true),
  );
  const mine = () => highlights.filter((h) => h.sourceId === props.source.id);
  const shown = () => {
    const now = spot();
    return now?.sourceId === props.source.id && !now.highlightId ? now.place : null;
  };
  const marksIn = (index: number, text: PageBlock[]) => segments(text, index, mine(), shown());
  const blockAt = (index: number) =>
    root.querySelectorAll<HTMLElement>("[data-block]").item(index) as HTMLElement | null;

  /* Where to be: at the words that were asked for, or where the reading stopped. */
  createEffect(
    on([() => blocks(), spot], ([text, now]) => {
      if (!text) return;
      const wanted = now?.sourceId === props.source.id ? now : null;
      const before = scrolls.get(props.source.id) ?? 0;
      requestAnimationFrame(() => {
        if (!root?.isConnected) return;
        if (!wanted) {
          props.scroller().scrollTop = before;
          return;
        }
        const to = wanted.highlightId
          ? root.querySelector(`[data-highlight="${CSS.escape(wanted.highlightId)}"]`)
          : root.querySelector("[data-shown]");
        to?.scrollIntoView?.({ block: "center" });
        if (wanted.highlightId) (to as HTMLElement | null)?.focus({ preventScroll: true });
      });
    }),
  );
  createEffect(() => {
    const scroller = props.scroller();
    const keep = () => {
      scrolls.set(props.source.id, scroller.scrollTop);
      setMarking(null);
    };
    scroller.addEventListener("scroll", keep, { passive: true });
    onCleanup(() => scroller.removeEventListener("scroll", keep));
  });

  const boxOf = (what: Range | Element) => {
    // Without layout, as in tests, there is no box.
    const box = what.getBoundingClientRect?.() ?? { top: 0, bottom: 0, left: 0, width: 0 };
    return { top: box.top, bottom: box.bottom, middle: box.left + box.width / 2 };
  };
  const openMark = (highlight: Highlight, el: Element, keys = false) => {
    setByKeys(keys);
    const { place, text } = highlight;
    setMarking({ at: boxOf(el), place, text, highlight });
  };
  const made = (highlight: Highlight) => {
    getSelection()?.removeAllRanges();
    const now = marking();
    if (now) setMarking({ ...now, highlight });
  };
  /** Offers the bar for what is selected now. */
  const look = () => {
    const selection = getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const place = range && root.contains(range.commonAncestorContainer) && placeOf(range, root);
    const text = blocks();
    if (!place || !text || !range) return;
    setByKeys(false);
    setMarking({ at: boxOf(range), place, text: wordsAt(text, place), highlight: null });
  };
  const outside = (e: PointerEvent) => {
    if ((e.target as Element).closest?.(".rs-bar")) return;
    setMarking(null);
    if (spot() && root.contains(e.target as Node)) setSpot(null);
  };
  const released = (e: PointerEvent) => {
    if (!(e.target as Element).closest?.(".rs-bar")) setTimeout(look);
  };
  document.addEventListener("pointerdown", outside);
  document.addEventListener("pointerup", released);
  onCleanup(() => {
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("pointerup", released);
  });

  /** Pages often begin with their own title, which already stands above the text. */
  const repeats = () => {
    const text = blocks.error ? undefined : blocks();
    const first = text?.[0];
    return (
      !!text &&
      first?.kind === "heading" &&
      plain(first.text) === plain(props.source.title) &&
      marksIn(0, text).every((part) => !part.highlight && !part.shown)
    );
  };
  const move = (by: number) => {
    const last = (blocks()?.length ?? 0) - 1;
    setAt(Math.max(repeats() ? 1 : 0, Math.min(last, at() + by)));
    blockAt(at())?.scrollIntoView?.({ block: "nearest" });
  };
  /** Highlights the selection, or the paragraph the keyboard is at, and offers a note. */
  const markHere = async () => {
    const text = blocks();
    const block = text?.[at()];
    const selection = getSelection();
    const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    const place = (range && placeOf(range, root)) ?? (block ? wholeBlock(block) : null);
    if (!text || !place) return;
    const known = mine().find((h) => JSON.stringify(h.place) === JSON.stringify(place));
    const highlight = known ?? (await mark(props.source.id, place, lastColor()));
    if (!highlight) return;
    selection?.removeAllRanges();
    const el = root.querySelector(`[data-highlight="${CSS.escape(highlight.id)}"]`);
    openMark(highlight, el ?? root, true);
  };
  const key = (e: KeyboardEvent) => {
    if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp"))
      move(e.key === "ArrowDown" ? 1 : -1);
    else if (e.key === "h" && !e.ctrlKey && !e.metaKey && !e.altKey) void markHere();
    else if (e.key === "Escape" && marking()) close();
    else if (e.shiftKey && e.key.startsWith("Arrow")) return void setTimeout(look);
    else return;
    e.preventDefault();
  };
  const close = () => {
    const inside = document.activeElement?.closest(".rs-bar");
    setMarking(null);
    if (inside) root.focus({ preventScroll: true });
  };

  const Words = (p: { block: PageBlock; index: number; all: PageBlock[] }) => (
    <For each={marksIn(p.index, p.all)}>
      {(part) => (
        <Show
          when={part.highlight}
          fallback={
            <Show when={part.shown} fallback={part.text}>
              <mark data-shown="">{part.text}</mark>
            </Show>
          }
        >
          {(h) => (
            // biome-ignore lint/a11y/useSemanticElements: a button cannot flow over several lines of text
            <span
              role="button"
              tabIndex={part.first ? 0 : -1}
              data-highlight={h().id}
              data-color={h().color}
              data-noted={part.first && h().note ? "" : undefined}
              aria-label={`${part.text}, highlighted${h().note ? `. Note: ${h().note}` : ""}`}
              onClick={(e) => {
                if (getSelection()?.isCollapsed === false) return;
                openMark(h(), e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                e.stopPropagation();
                openMark(h(), e.currentTarget, true);
              }}
            >
              {part.text}
            </span>
          )}
        </Show>
      )}
    </For>
  );

  return (
    <>
      <article
        ref={root}
        class="rs-text"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard moves and marks here
        tabIndex={0}
        aria-label={`Text of ${props.source.title}`}
        aria-describedby={keysId}
        onKeyDown={key}
      >
        <Show when={blocks.error}>
          <p class="rs-problem" role="alert">
            The kept text could not be loaded.
          </p>
        </Show>
        <Show when={!blocks.error && blocks()} keyed>
          {(all) => (
            <For each={all}>
              {(block, i) => (
                <Block block={block} at={at() === i()} repeats={i() === 0 && repeats()}>
                  <Words block={block} index={i()} all={all} />
                </Block>
              )}
            </For>
          )}
        </Show>
      </article>
      <p id={keysId} class="ui-hidden">
        Alt with the up and down arrows moves by paragraph. H highlights the paragraph or what is
        selected.
      </p>
      <Show when={marking()}>
        <MarkBar
          marking={{ ...(barred() as Marking), highlight: fresh(barred()?.highlight ?? null) }}
          source={props.source}
          focus={byKeys()}
          onMade={made}
          onClose={close}
        />
      </Show>
    </>
  );
}

/** A highlight as it is now, after a change of colour or note. */
const fresh = (h: Highlight | null) => h && (highlights.find((x) => x.id === h.id) ?? h);

const plain = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

function Block(props: { block: PageBlock; at: boolean; repeats: boolean; children: JSX.Element }) {
  const { id, kind, level } = props.block;
  const at = () => (props.at ? "" : undefined);
  if (kind !== "heading") {
    return (
      <div data-block={id} data-kind={kind} data-at={at()}>
        {props.children}
      </div>
    );
  }
  return (
    // The title of the source is the first level, and a text may skip levels.
    // biome-ignore lint/a11y/useSemanticElements: the level comes with the text
    <div
      role="heading"
      aria-level={Math.min(6, (level ?? 2) + 1)}
      data-block={id}
      data-kind={kind}
      data-level={level ?? 2}
      hidden={props.repeats}
      data-at={at()}
    >
      {props.children}
    </div>
  );
}
