import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Highlight, HighlightColor, Place, ResearchSource } from "../../lib/commands/research";
import { Icon, IconButton } from "../../ui";
import { revealLive } from "../conversation";
import { askAboutWords } from "./ask";
import { addHighlight, attempt, deleteHighlight, HIGHLIGHT_COLORS, updateHighlight } from "./state";
import { toNotebook } from "./to-notebook";

const LAST = "nagi.research.color";
/** The colour used last is the one the keyboard uses next. */
export function lastColor(): HighlightColor {
  try {
    const kept = localStorage.getItem(LAST);
    return HIGHLIGHT_COLORS.find((c) => c.value === kept)?.value ?? "amber";
  } catch {
    return "amber";
  }
}
function keepColor(color: HighlightColor): void {
  try {
    localStorage.setItem(LAST, color);
  } catch {
    // Not remembered, which is harmless.
  }
}

/** Selected words, or a highlight that is there already. */
export interface Marking {
  at: { top: number; bottom: number; middle: number };
  place: Place | null;
  text: string;
  highlight: Highlight | null;
}

export async function mark(
  sourceId: string,
  place: Place,
  color: HighlightColor,
): Promise<Highlight | undefined> {
  const made = await attempt("The highlight could not be saved.", () =>
    addHighlight(sourceId, place, color),
  );
  if (made) keepColor(color);
  return made;
}

/** The small bar over a selection or a highlight. */
export function MarkBar(props: {
  marking: Marking;
  source: ResearchSource;
  /** What was selected is a highlight now. */
  onMade: (highlight: Highlight) => void;
  /** Puts the keyboard back into the text when it was in here. */
  onClose: () => void;
  /** Opened from the keyboard, so it takes the keyboard. */
  focus: boolean;
}) {
  let root!: HTMLDivElement;
  let field: HTMLTextAreaElement | undefined;
  const [place, setPlace] = createSignal({ left: 0, top: 0 });
  const highlight = () => props.marking.highlight;
  const [noting, setNoting] = createSignal(false);

  const settle = () => {
    const { top, bottom, middle } = props.marking.at;
    const { offsetWidth: width, offsetHeight: height } = root;
    const above = top - height - 8;
    setPlace({
      left: Math.max(8, Math.min(middle - width / 2, window.innerWidth - width - 8)),
      top: above >= 8 ? above : Math.min(bottom + 8, window.innerHeight - height - 8),
    });
  };
  onMount(() => {
    settle();
    if (props.focus) root.querySelector("button")?.focus();
  });
  createEffect(
    on(
      () => props.marking.highlight?.id,
      () => setNoting(!!props.marking.highlight?.note),
    ),
  );
  createEffect(on([() => props.marking, noting], () => queueMicrotask(settle)));

  const saveNote = () => {
    const now = highlight();
    const note = field?.value.trim() ?? "";
    if (!now || note === now.note) return;
    void attempt("The note could not be saved.", () => updateHighlight(now, { note }));
  };
  // Leaving in any way keeps what was written.
  onCleanup(saveNote);

  const pick = async (color: HighlightColor) => {
    const now = highlight();
    if (now) {
      keepColor(color);
      await attempt("The colour could not be changed.", () => updateHighlight(now, { color }));
      return;
    }
    const { place } = props.marking;
    const made = place && (await mark(props.source.id, place, color));
    if (made) props.onMade(made);
  };
  const send = async () => {
    const { place } = props.marking;
    const now = highlight() ?? (place && (await mark(props.source.id, place, lastColor())));
    if (!now) return;
    if (!highlight()) props.onMade(now);
    saveNote();
    await toNotebook([{ ...now, note: field?.value.trim() ?? now.note }]);
  };
  const remove = async () => {
    const now = highlight();
    if (!now) return;
    props.onClose();
    await attempt("The highlight could not be deleted.", () => deleteHighlight(now));
  };
  const startNote = () => {
    setNoting(true);
    queueMicrotask(() => field?.focus());
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" || (e.key === "Enter" && e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    }
  };

  return (
    <div
      ref={root}
      class="rs-bar"
      role="toolbar"
      aria-label={highlight() ? "This highlight" : "Selected words"}
      tabIndex={-1}
      style={{ left: `${place().left}px`, top: `${place().top}px` }}
      onKeyDown={key}
      // The selection stays while the bar is used.
      onPointerDown={(e) => !(e.target as Element).closest("textarea") && e.preventDefault()}
    >
      <div class="rs-bar-row">
        <For each={HIGHLIGHT_COLORS}>
          {(color) => (
            <button
              type="button"
              class="rs-dot"
              data-color={color.value}
              title={color.name}
              aria-label={highlight() ? color.name : `Highlight in ${color.name.toLowerCase()}`}
              aria-pressed={highlight() ? highlight()?.color === color.value : undefined}
              onClick={() => void pick(color.value)}
            />
          )}
        </For>
        <hr />
        <Show when={highlight() && !noting()}>
          <button type="button" class="rs-act" onClick={startNote}>
            <Icon name="edit" size={14} />
            Note
          </button>
        </Show>
        <button type="button" class="rs-act" onClick={() => void send()}>
          <Icon name="notebook" size={14} />
          To notebook
        </button>
        <button
          type="button"
          class="rs-act"
          onClick={() => {
            askAboutWords(props.source, props.marking.text);
            props.onClose();
          }}
        >
          <Icon name="agent" size={14} />
          Ask
        </button>
        <Show when={highlight()}>
          <Show when={props.source.url}>
            {(url) => (
              <IconButton
                icon="browse"
                size={14}
                label="Show on the live page"
                onClick={() => {
                  const { text } = props.marking;
                  props.onClose();
                  void revealLive({ url: url(), text });
                }}
              />
            )}
          </Show>
          <IconButton
            icon="trash"
            size={14}
            label="Delete highlight"
            onClick={() => void remove()}
          />
        </Show>
      </div>
      <Show when={noting() && highlight()} keyed>
        {(now) => (
          <textarea
            ref={field}
            class="rs-note"
            aria-label="Note on this highlight"
            placeholder="Write a note"
            maxLength={5000}
            rows={2}
            value={now.note}
            onBlur={saveNote}
          />
        )}
      </Show>
    </div>
  );
}
