import { For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { Button, Dialog } from "../../ui";
import { reducedMotion } from "../../ui/motion";
import { closeNews, showAllNews, shown, versions } from "./state";
import { type Part, readParts } from "./words";
import "./news.css";

const solid = () => (settings()?.reduceTransparency ? "" : undefined);

function Parts(props: { parts: Part[] }) {
  return (
    <For each={props.parts}>
      {(part) => (
        <section>
          <Show when={part.heading}>
            <h4>{part.heading}</h4>
          </Show>
          <For each={part.words}>{(line) => <p>{line}</p>}</For>
          <Show when={part.items.length}>
            <ul>
              <For each={part.items}>
                {(item) => (
                  <li>
                    <Show when={item.lead}>
                      <strong>{item.lead}</strong>{" "}
                    </Show>
                    {item.rest}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      )}
    </For>
  );
}

/** What a new version says about itself, before it is here. */
export function Notes(props: { text: string }) {
  return (
    <div class="nw" data-solid={solid()}>
      <Parts parts={readParts(props.text)} />
    </div>
  );
}

/** Opens once after an update, and from Settings. */
export function News() {
  let list: HTMLDivElement | undefined;
  /** The ones before those that were on screen, which is where the person wants to go. */
  const earlier = () => {
    const from = shown()?.length ?? 0;
    showAllNews();
    list?.children[from]?.scrollIntoView?.({
      behavior: reducedMotion() ? "instant" : "smooth",
      block: "start",
    });
  };
  const several = () => (shown()?.length ?? 0) > 1;
  return (
    <Dialog
      open={shown() !== null}
      size="medium"
      title={several() ? "What's new" : `What's new in Nagi ${shown()?.[0]?.version ?? ""}`}
      onClose={closeNews}
      footer={
        <>
          <Show when={(shown()?.length ?? 0) < versions.length}>
            <Button kind="quiet" onClick={earlier}>
              Earlier versions
            </Button>
          </Show>
          <Button kind="primary" autofocus onClick={closeNews}>
            Done
          </Button>
        </>
      }
    >
      <div class="nw" data-solid={solid()} ref={list}>
        <For each={shown()}>
          {(version) => (
            <article>
              <Show when={several()} fallback={<p class="nw-date">{version.date}</p>}>
                <h3>
                  Nagi {version.version} <span class="nw-date">{version.date}</span>
                </h3>
              </Show>
              <Parts parts={version.parts} />
            </article>
          )}
        </For>
      </div>
    </Dialog>
  );
}
