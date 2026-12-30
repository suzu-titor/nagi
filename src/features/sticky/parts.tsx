/** What the floating note and the wall have in common. */
import { createSignal, For, onMount, Show } from "solid-js";
import { type Sticky, TINTS, type Tint } from "../../lib/commands/sticky";
import type { PageSource } from "../../lib/contracts";
import { Icon } from "../../ui";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import { iconOf, projectOf } from "./origin";

export const TINT_NAMES: Record<Tint, string> = {
  straw: "Straw",
  sage: "Sage",
  rose: "Rose",
  lilac: "Lilac",
  clay: "Clay",
  plain: "Plain",
};

/** Where it was written. Pressing a page opens it. */
export function Origin(props: {
  source: PageSource | undefined;
  workspaceId?: string;
  tabIndex?: number;
  onOpenUrl: (url: string) => void;
}) {
  const project = () => (props.workspaceId ? projectOf({ workspaceId: props.workspaceId }) : null);
  return (
    <Show
      when={props.source}
      fallback={
        <Show when={project()} fallback={<span class="sn-from" />}>
          {(name) => (
            <span class="sn-from" title={`Written in ${name()}`}>
              <Icon name="folder" size={13} />
              <span dir="auto">{name()}</span>
            </span>
          )}
        </Show>
      }
    >
      {(source) => (
        <button
          type="button"
          class="sn-from"
          tabIndex={props.tabIndex}
          title={`Open ${source().url}`}
          onClick={() => props.onOpenUrl(source().url)}
        >
          <SiteMark url={source().url} title={source().title} icon={iconOf(source().url)} />
          <span dir="auto">{source().title || siteName(source().url)}</span>
        </button>
      )}
    </Show>
  );
}

/** The colours of paper, as one choice. The arrow keys move through them. */
export function Tints(props: { value: Tint; onChoose: (tint: Tint) => void; onDone: () => void }) {
  let root!: HTMLFieldSetElement;
  onMount(() => root.querySelector<HTMLElement>("input:checked")?.focus());
  return (
    <fieldset
      ref={root}
      class="sn-tints"
      onKeyDown={(e) => {
        if (e.key !== "Escape" && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        props.onDone();
      }}
    >
      <legend class="ui-hidden">Paper</legend>
      <For each={TINTS}>
        {(tint) => (
          <label class="sn-tint" data-tint={tint} title={TINT_NAMES[tint]}>
            <input
              type="radio"
              class="ui-hidden"
              name="sticky-tint"
              aria-label={TINT_NAMES[tint]}
              checked={props.value === tint}
              onChange={() => props.onChoose(tint)}
              // A press on a colour is the whole choice. Arrow keys go on looking.
              onClick={(e) => {
                if (!e.detail) return;
                // Said here, as the colours are gone before the browser tells of the change.
                props.onChoose(tint);
                props.onDone();
              }}
            />
          </label>
        )}
      </For>
    </fieldset>
  );
}

type Piece = { quote: boolean; text: string };
/** The text without Markdown's marks for a quote, which is drawn as one instead. */
export function piecesOf(body: string): Piece[] {
  const pieces: Piece[] = [];
  for (const line of body.split("\n")) {
    const quote = /^>\s?/.test(line);
    const text = quote ? line.replace(/^>\s?/, "") : line;
    const last = pieces.at(-1);
    if (last?.quote === quote) last.text += `\n${text}`;
    else pieces.push({ quote, text });
  }
  return pieces
    .map((p) => ({ ...p, text: p.text.replace(/^\n+|\s+$/g, "") }))
    .filter((p) => p.text);
}

/** The words of a note, to be read. The first line stands out as it names the note. */
export function Words(props: { note: Pick<Sticky, "title" | "body"> }) {
  const pieces = () => piecesOf(props.note.body);
  return (
    <span class="sn-words" dir="auto">
      <Show when={props.note.title}>
        <strong>{props.note.title}</strong>
      </Show>
      <For each={pieces()}>
        {(piece) => <span data-quote={piece.quote ? "" : undefined}>{piece.text}</span>}
      </For>
    </span>
  );
}

/** A press that swaps something for something else keeps the keyboard near. */
export function useTints() {
  const [choosing, setChoosing] = createSignal(false);
  let button: HTMLButtonElement | undefined;
  return {
    choosing,
    open: () => setChoosing(true),
    done: () => {
      setChoosing(false);
      button?.focus();
    },
    ref: (el: HTMLButtonElement) => {
      button = el;
    },
  };
}
