import {
  type Component,
  createEffect,
  createSignal,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { workspace } from "../../lib/app-state";
import { Button } from "../../ui";

/** Mounts on first use, then hides instead of unmounting, so work in progress survives. */
export function Keep(props: { when: boolean; class?: string; children: JSX.Element }) {
  const [used, setUsed] = createSignal(false);
  createEffect(() => {
    if (props.when) setUsed(true);
  });
  return (
    <Show when={used()}>
      <div class={props.class ?? "sh-keep"} hidden={!props.when}>
        {props.children}
      </div>
    </Show>
  );
}

/** The element's size. A hidden element keeps the last size it had. */
export function useSize(get: () => HTMLElement) {
  const [size, setSize] = createSignal({ width: innerWidth, height: innerHeight });
  onMount(() => {
    const el = get();
    const read = () => {
      if (el.clientWidth > 0) setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    read();
    const watcher = new ResizeObserver(read);
    watcher.observe(el);
    onCleanup(() => watcher.disconnect());
  });
  return size;
}

/** Shown in place of a tool that could run project code before it is trusted. */
export function Guarded(props: {
  what: string;
  pane: Component;
  onTrust: () => void;
  onOpenFolder?: () => void;
  onOpenSample?: () => void;
}) {
  return (
    <Show
      when={workspace()?.trusted}
      fallback={
        <div class="sh-gate">
          <Show
            when={workspace()?.path}
            fallback={
              <>
                <p>There is no project folder here, so {props.what} has nothing to work with.</p>
                <Show when={props.onOpenFolder || props.onOpenSample}>
                  <div class="sh-gate-actions">
                    <Show when={props.onOpenFolder}>
                      {(openFolder) => (
                        <Button icon="folder" onClick={() => openFolder()()}>
                          Open a folder
                        </Button>
                      )}
                    </Show>
                    <Show when={props.onOpenSample}>
                      {(openSample) => (
                        <Button kind="quiet" icon="research" onClick={() => openSample()()}>
                          Try a sample project
                        </Button>
                      )}
                    </Show>
                  </div>
                </Show>
              </>
            }
          >
            <p>{`Trust this project to use ${props.what}. It can run code from the project's folder.`}</p>
            <Button icon="shield" onClick={() => props.onTrust()}>
              Review and trust…
            </Button>
          </Show>
        </div>
      }
    >
      <props.pane />
    </Show>
  );
}
