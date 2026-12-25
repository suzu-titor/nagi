import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { Place } from "../../lib/commands/newtab";
import { AppError, call } from "../../lib/ipc";
import { Button } from "../../ui";

/** Choose a place by name. Nagi never asks where you are. */
export function PlaceSearch(props: { onChoose: (place: Place) => void }) {
  const id = createUniqueId();
  const [text, setText] = createSignal("");
  const [found, setFound] = createSignal<Place[] | null>(null);
  const [problem, setProblem] = createSignal("");
  const [asking, setAsking] = createSignal(false);

  const search = async (e: SubmitEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (text().trim().length < 2 || asking()) return;
    setAsking(true);
    setProblem("");
    try {
      setFound(await call("newtab_places", { query: text().trim() }));
    } catch (cause) {
      setFound(null);
      setProblem(cause instanceof AppError ? cause.message : "Couldn't search for that place.");
    }
    setAsking(false);
  };

  return (
    <div class="nt-places">
      <form onSubmit={search}>
        <label class="ui-hidden" for={id}>
          Town or city
        </label>
        <input
          id={id}
          class="nt-input"
          type="text"
          placeholder="Town or city"
          autocomplete="off"
          spellcheck={false}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <Button type="submit" disabled={text().trim().length < 2 || asking()}>
          {asking() ? "Searching" : "Search"}
        </Button>
      </form>
      <Show when={problem()}>
        <p class="nt-problem" role="alert">
          {problem()}
        </p>
      </Show>
      <Show when={found()}>
        {(places) => (
          <Show when={places().length} fallback={<p role="status">No place has that name.</p>}>
            <ul aria-label="Places">
              <For each={places()}>
                {(place) => (
                  <li>
                    <button type="button" class="nt-row" onClick={() => props.onChoose(place)}>
                      <span>{place.name}</span>
                      <small>{place.area}</small>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <p class="nt-note">What you type is sent to Open-Meteo, which answers with the weather.</p>
    </div>
  );
}
