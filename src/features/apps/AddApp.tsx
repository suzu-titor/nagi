import { createSignal, For, onMount, Show } from "solid-js";
import { Button, IconButton } from "../../ui";
import { AppMark } from "./AppMark";
import { CATALOGUE, type KnownApp } from "./catalogue";
import { fromAddress, fromCatalogue } from "./model";
import { addApp, apps, closePanel, openApp } from "./state";

const newId = () => crypto.randomUUID();

/** The services Nagi knows by name, and a field for any other address. */
export function AddApp() {
  let field!: HTMLInputElement;
  const [wrong, setWrong] = createSignal(false);
  const kept = (app: KnownApp) => apps().items.find((a) => a.known === app.key);
  onMount(() => field.focus({ preventScroll: true }));

  const own = (e: Event) => {
    e.preventDefault();
    const app = fromAddress(field.value, newId());
    setWrong(!app);
    if (app) addApp(app);
  };

  return (
    <div class="ap-add">
      <header class="ap-bar">
        <h2>Add an app</h2>
        <IconButton icon="close" label="Close panel" onClick={closePanel} />
      </header>
      <div class="ap-add-scroll">
        <Show when={!apps().items.length}>
          <p class="ap-about">Keep your chats, music and mail beside the page you are on.</p>
        </Show>
        <form class="ap-form" onSubmit={own}>
          <input
            ref={field}
            class="ui-input"
            aria-label="Web address"
            aria-invalid={wrong()}
            placeholder="Any web address"
            autocomplete="off"
            spellcheck={false}
            onInput={() => setWrong(false)}
          />
          <Button type="submit">Add</Button>
        </form>
        <Show when={wrong()}>
          <p class="ap-wrong" role="alert">
            Enter a web address, such as example.com.
          </p>
        </Show>
        <ul class="ap-choices">
          <For each={CATALOGUE}>
            {(known) => (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    const has = kept(known);
                    if (has) openApp(has.id);
                    else addApp(fromCatalogue(known, newId()));
                  }}
                >
                  <AppMark app={{ known: known.key, title: known.title, icon: null }} />
                  <span class="ap-name">
                    {known.title}
                    <Show when={known.note}>
                      <small>{known.note}</small>
                    </Show>
                  </span>
                  <Show when={kept(known)}>
                    <small class="ap-has">On the rail</small>
                  </Show>
                </button>
              </li>
            )}
          </For>
        </ul>
        <p class="ap-hint">Apps and tabs share sign-ins, so signing in once covers both.</p>
      </div>
    </div>
  );
}
