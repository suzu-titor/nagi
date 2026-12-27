/** Says over the message box who else works at the same task, and leads to them. */
import { createEffect, For, lazy, on, Show, Suspense } from "solid-js";
import { Button } from "../../ui";
import { ProviderMark } from "../conversation/ProviderMark";
import { conversation, threadId } from "../conversation/state";
import { StateGlyph } from "../shell/StateGlyph";
import { STATE_WORD, threadState } from "../shell/threads";
import { nameOf } from "./start";
import { comparing, goTo, setComparing, siblings } from "./state";
import "./siblings.css";

const CompareView = lazy(() => import("./CompareView").then((m) => ({ default: m.CompareView })));

export function JobStrip(props: { onOpenUrl: (url: string) => void }) {
  createEffect(on(threadId, () => setComparing(false), { defer: true }));
  return (
    <Show when={siblings().length > 0}>
      <nav class="jb-strip" aria-label="The same task">
        <div class="jb-ones">
          <For each={siblings()}>
            {(t) => {
              const state = () => threadState(t, conversation.open);
              const name = () =>
                t.provider ? nameOf({ provider: t.provider, model: t.model }) : "Not begun";
              return (
                <button
                  type="button"
                  class="jb-one"
                  aria-current={t.id === threadId() ? "page" : undefined}
                  aria-label={`${name()}, ${STATE_WORD[state()]}`}
                  title={STATE_WORD[state()]}
                  onClick={() => goTo(t.id)}
                >
                  <Show when={t.provider}>{(id) => <ProviderMark id={id()} />}</Show>
                  <span>{name()}</span>
                  <StateGlyph state={state()} unread={t.unread} />
                </button>
              );
            }}
          </For>
        </div>
        <Button data-size="small" onClick={() => setComparing(true)}>
          Compare
        </Button>
      </nav>
      <Show when={comparing() && threadId()}>
        {(id) => (
          <Suspense>
            <CompareView
              threadId={id()}
              onOpenUrl={(url) => {
                setComparing(false);
                props.onOpenUrl(url);
              }}
            />
          </Suspense>
        )}
      </Show>
    </Show>
  );
}
