import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { overlays, runtime } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import "./browser.css";

// Keep a previous mount's delayed hide ahead of a replacement mount's show.
const pending = new Map<string, Promise<void>>();
function queue(id: string, action: () => Promise<void>) {
  const next = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
  pending.set(id, next);
  const release = () => {
    if (pending.get(id) === next) pending.delete(id);
  };
  next.then(release, release);
  return next;
}
export function BrowserPane(props: { tabId: string }) {
  let pane!: HTMLDivElement;
  const [snapshot, setSnapshot] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string>();
  const [attempt, setAttempt] = createSignal(0);
  const error = () => runtime[props.tabId]?.error?.message ?? failure();
  createEffect(() => {
    const id = props.tabId;
    attempt();
    setFailure(undefined);
    setSnapshot(null);
    let disposed = false,
      visible = false,
      busy = false,
      frame = 0,
      last = "";
    const tick = () => {
      if (disposed) return;
      frame = requestAnimationFrame(tick);
      if (busy) return;
      const { x, y, width, height } = pane.getBoundingClientRect();
      const covered = overlays() > 0;
      const show =
        !covered && !document.hidden && !error() && width >= 1 && height >= 1 && x >= 0 && y >= 0;
      const key = [x, y, width, height, devicePixelRatio].join(",");
      if (show === visible && (!show || last === key)) return;
      busy = true;
      void queue(id, async () => {
        if (disposed) return;
        if (!show) {
          if (covered) {
            const png = await call("browser_snapshot", { id }).catch(() => null);
            if (!disposed) setSnapshot(png);
          }
          await call("browser_hide", { id });
        } else {
          await call(visible ? "browser_set_bounds" : "browser_show", {
            id,
            bounds: { x, y, width, height },
          });
          if (!disposed) setSnapshot(null);
        }
        visible = show;
        last = key;
      })
        .catch((e) => {
          if (!disposed) setFailure(String(e));
        })
        .finally(() => {
          busy = false;
        });
    };
    untrack(tick);
    const visibility = () => {
      if (document.hidden) {
        void queue(id, async () => {
          await call("browser_hide", { id });
          visible = false;
        }).catch(() => {});
      }
      last = "";
    };
    document.addEventListener("visibilitychange", visibility);
    onCleanup(() => {
      disposed = true;
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visibility);
      void queue(id, async () => {
        await call("browser_hide", { id });
      }).catch(() => {});
    });
  });
  async function retry() {
    const id = props.tabId;
    try {
      if (runtime[id]?.error) await call("browser_reload", { id });
      setAttempt((n) => n + 1);
    } catch (e) {
      setFailure(String(e));
    }
  }
  return (
    <div ref={pane} class="browser-pane">
      <Show when={overlays() > 0 && snapshot()}>{(src) => <img src={src()} alt="" />}</Show>
      <Show when={error()}>
        {(message) => (
          <div role="alert">
            <p>{message()}</p>
            <button type="button" onClick={retry}>
              Try again
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
