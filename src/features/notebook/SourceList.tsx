import { createEffect, createSignal, For, on, Show } from "solid-js";
import type { Note, PageSource } from "../../lib/contracts";
import { Icon } from "../../ui";
import type { RevealResult } from "../conversation";
import { siteName, when } from "../shell/sites";
import { sourceTitle } from "./cite";
import { removeSource } from "./pages";

export interface Showing {
  id: string;
  result: Exclude<RevealResult, "stopped"> | "opening";
}

const SAID = {
  opening: "Opening the page…",
  shown: null,
  changed: "This page has changed since you captured it. This is the saved passage.",
  unmarked: "Nagi can't mark a passage in a PDF. This is the saved passage.",
  failed: "The page could not be opened. This is the saved passage.",
} as const;

const LONG = 220;
/** Pages whose list was left open. */
const openLists = new Set<string>();

/** Where the page's claims come from, in the order the text uses them. */
export function SourceList(props: {
  note: Note;
  numbers: Map<string, number>;
  showing: Showing | null;
  onSource: (source: PageSource) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [full, setFull] = createSignal<ReadonlySet<string>>(new Set());
  let list: HTMLOListElement | undefined;
  createEffect(
    on(
      () => props.note.id,
      (id) => setOpen(openLists.has(id)),
    ),
  );
  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) openLists.add(props.note.id);
    else openLists.delete(props.note.id);
  };
  // The saved passage only takes over when the page itself cannot show it.
  createEffect(() => {
    const now = props.showing;
    if (!now || now.result === "shown" || now.result === "opening") return;
    toggle(true);
    // The list may only be on its way.
    requestAnimationFrame(() =>
      list?.querySelector(`[data-source="${now.id}"]`)?.scrollIntoView({ block: "nearest" }),
    );
  });
  const sorted = () => {
    const place = (s: PageSource) => props.numbers.get(s.id) ?? Number.MAX_SAFE_INTEGER;
    return [...props.note.sources].sort((a, b) => place(a) - place(b));
  };
  const count = () => props.note.sources.length;

  return (
    <Show when={count() > 0}>
      <section class="nb-sources" aria-label="Sources">
        <button
          type="button"
          class="nb-sources-toggle"
          aria-expanded={open()}
          onClick={() => toggle(!open())}
        >
          <Icon name="right" size={14} />
          {count() === 1 ? "1 source" : `${count()} sources`}
        </button>
        <Show when={open()}>
          <ol ref={list}>
            <For each={sorted()}>
              {(source) => {
                const number = () => props.numbers.get(source.id);
                const showing = () => (props.showing?.id === source.id ? props.showing : null);
                const long = () => [...(source.excerpt ?? "")].length > LONG;
                return (
                  <li data-source={source.id} data-showing={showing() ? "" : undefined}>
                    <span class="nb-source-number">
                      <Show when={number()}>{(n) => <span class="nb-number">{n()}</span>}</Show>
                    </span>
                    <div>
                      <button
                        type="button"
                        class="nb-source-title"
                        title="Show this passage on its page"
                        onClick={() => props.onSource(source)}
                      >
                        {sourceTitle(source)}
                      </button>
                      <p class="nb-source-facts">
                        <span>{siteName(source.url) || "Kept in Research"}</span>
                        <span>Captured {when(source.capturedAt)}</span>
                        <Show when={!number()}>
                          <span>Not cited</span>
                          <button
                            type="button"
                            class="nb-quiet"
                            aria-label={`Remove ${sourceTitle(source)}`}
                            onClick={() => void removeSource(props.note, source)}
                          >
                            Remove
                          </button>
                        </Show>
                      </p>
                      <Show when={showing() && SAID[showing()?.result ?? "shown"]}>
                        {(text) => (
                          <p class="nb-source-said" role="status">
                            {text()}
                          </p>
                        )}
                      </Show>
                      <Show when={source.excerpt}>
                        <blockquote data-clamp={long() && !full().has(source.id) ? "" : undefined}>
                          <span>{source.excerpt}</span>
                        </blockquote>
                        <Show when={long() && !full().has(source.id)}>
                          <button
                            type="button"
                            class="nb-quiet"
                            onClick={() => setFull(new Set([...full(), source.id]))}
                          >
                            Show all
                          </button>
                        </Show>
                      </Show>
                    </div>
                  </li>
                );
              }}
            </For>
          </ol>
        </Show>
      </section>
    </Show>
  );
}
