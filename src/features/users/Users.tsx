import { For, onMount, Show } from "solid-js";
import { openMenu } from "../../ui";
import { Wordmark } from "../shell/Brand";
import { Sky, underSky, useSky, wearSky } from "../sky";
import { Badge } from "./Badge";
import { current, menu, opening, switchTo, users } from "./state";
import "./users.css";

/** Whose Nagi this is, on the start screen. Someone who is alone needs no name there. */
export function UserMark() {
  const alone = () => users()?.users.length === 1;
  return (
    <Show when={current()}>
      {(u) => (
        <button
          type="button"
          class="user-mark"
          aria-haspopup="menu"
          aria-label={`Users, ${u().name}`}
          title={alone() ? "Users" : undefined}
          onClick={(e) => openMenu(e.currentTarget, "Users", menu(), "end")}
        >
          <Badge user={u()} />
          <Show when={!alone()}>
            <span>{u().name}</span>
          </Show>
        </button>
      )}
    </Show>
  );
}

/** Asks who is here, under Nagi's sky, before anything of a user is shown. */
export function Chooser() {
  const live = useSky(() => true);
  wearSky(live);
  let screen!: HTMLElement;
  let words!: HTMLDivElement;
  let list!: HTMLDivElement;
  const quiet = () => {
    const [box, from] = [words.getBoundingClientRect(), screen.getBoundingClientRect()];
    const top = box.top - from.top + screen.scrollTop;
    return [box.left - from.left, top, box.right - from.left, top + box.height] as const;
  };
  const rows = () => [...list.querySelectorAll<HTMLElement>("button")];
  onMount(() => (list.querySelector<HTMLElement>("[data-last]") ?? rows()[0])?.focus());
  const move = (e: KeyboardEvent) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  return (
    <main
      ref={screen}
      class="gr user-chooser"
      data-first=""
      data-sky={live.shown() ? live.paint().tone : undefined}
      style={underSky(live)}
    >
      <div class="gr-drag" aria-hidden="true" />
      <Show when={live.shown()}>
        <div class="gr-sky">
          <Sky live={live} words={quiet} />
        </div>
      </Show>
      <div class="gr-page">
        <header class="gr-top">
          <Wordmark height={34} />
        </header>
        <div ref={words} class="gr-hello">
          <h1 id="user-ask">Who is here?</h1>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring a form's look and words */}
        <div ref={list} class="user-list" role="group" aria-labelledby="user-ask" onKeyDown={move}>
          <For each={users()?.users}>
            {(user) => (
              <button
                type="button"
                data-last={user.id === current()?.id ? "" : undefined}
                onClick={() => void switchTo(user)}
              >
                <Badge user={user} size="large" />
                <span>{user.name}</span>
              </button>
            )}
          </For>
        </div>
        <p role="status">{opening() ? `Opening Nagi for ${opening()}` : ""}</p>
      </div>
    </main>
  );
}
