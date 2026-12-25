import { createSignal, For, Show } from "solid-js";
import { OnShelf, SavedSource } from "./Desk";
import { latest, OnePreview } from "./Recent";
import { all, saved } from "./state";

/** As many as the native side sends for the whole project. */
const NEWEST = 60;

/** Everything that was saved in this project, whichever research it is in. */
export function Sources() {
  const [words, setWords] = createSignal("");
  const found = () => {
    const wanted = words().toLowerCase().split(/\s+/).filter(Boolean);
    return saved.filter((s) => {
      const within = all.find((r) => r.id === s.researchId)?.title ?? "";
      const text = [s.title, s.url, s.path, within, ...s.tags].join(" ").toLowerCase();
      return wanted.every((w) => text.includes(w));
    });
  };
  return (
    <>
      <header class="rs-top">
        <h1>Sources</h1>
        <Show when={saved.length > 0}>
          <input
            type="search"
            class="rs-find"
            aria-label="Find a source"
            placeholder="Find a source"
            onInput={(e) => setWords(e.currentTarget.value)}
          />
        </Show>
      </header>
      <Show
        when={found().length > 0}
        fallback={
          <p class="rs-hint">
            {saved.length > 0
              ? "No source has these words."
              : "Pages, files and notes that you add to a research are kept here."}
          </p>
        }
      >
        <ul class="rs-documents">
          <For each={found()}>{(s) => <SavedSource source={s} />}</For>
        </ul>
        <Show when={saved.length >= NEWEST}>
          <p class="rs-hint">These are the {NEWEST} newest. Older ones are in their research.</p>
        </Show>
      </Show>
    </>
  );
}

export function Favorites() {
  const books = () => latest().filter((b) => b.favorite);
  const work = () => all.filter((r) => r.favorite);
  return (
    <>
      <header class="rs-top">
        <h1>Favorites</h1>
      </header>
      <Show
        when={books().length + work().length > 0}
        fallback={
          <p class="rs-hint">
            Choose “Add to favorites” in the menu of a notebook or a research to keep it here.
          </p>
        }
      >
        <Show when={books().length > 0}>
          <section class="rs-recent" data-all="" aria-label="Notebooks">
            <header>
              <h2>Notebooks</h2>
            </header>
            <ul>
              <For each={books()}>{(book) => <OnePreview book={book} />}</For>
            </ul>
          </section>
        </Show>
        <Show when={work().length > 0}>
          <section class="rs-part" aria-label="Research">
            <h2>Research</h2>
            <ul class="rs-shelf">
              <For each={work()}>{(r) => <OnShelf research={r} />}</For>
            </ul>
          </section>
        </Show>
      </Show>
    </>
  );
}
