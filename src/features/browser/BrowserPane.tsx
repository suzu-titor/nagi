import { createEffect, createSignal, type JSX, onCleanup, Show, untrack } from "solid-js";
import { overlays, runtime } from "../../lib/app-state";
import type { Bounds } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, closeMenu } from "../../ui";
import { settling } from "../../ui/motion";
import { pageStill } from "../../ui/overlay";
import "./browser.css";
import { roundPage, sheetAround } from "./corners";
import { FindBar } from "./FindBar";

/** The native page a pane places: a tab's unless told otherwise. */
export interface Surface {
  show: (id: string, bounds: Bounds) => Promise<unknown>;
  move: (id: string, bounds: Bounds) => Promise<unknown>;
  hide: (id: string) => Promise<unknown>;
  snapshot: (id: string) => Promise<string | null>;
  reload: (id: string) => Promise<unknown>;
  page: (
    id: string,
  ) =>
    | { url: string; error?: { code: string; message: string } | null; ready?: boolean }
    | undefined;
}

const TAB: Surface = {
  show: (id, bounds) => call("browser_show", { id, bounds }),
  move: (id, bounds) => call("browser_set_bounds", { id, bounds }),
  hide: (id) => call("browser_hide", { id }),
  snapshot: (id) => call("browser_snapshot", { id }),
  reload: (id) => call("browser_reload", { id }),
  page: (id) => runtime[id],
};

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
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** What to say for the codes the core reports. */
function problem(code: string, url: string, message: string): [title: string, text: string] {
  let site = "this site";
  try {
    site = new URL(url).host || site;
  } catch {}
  switch (code) {
    case "dns":
      return [`Can't find ${site}`, "Check the address and your internet connection."];
    case "offline":
      return [`Can't reach ${site}`, "The site may be down, or this computer may be offline."];
    case "tls":
      return [
        `The connection to ${site} isn't safe`,
        "Its security certificate could not be verified, so someone else could be reading or changing the page.",
      ];
    case "crash":
      return [
        "This page stopped working",
        "Load it again to carry on. Unsaved typing may be lost.",
      ];
    default:
      return ["This page didn't load", message];
  }
}
/**
 * The pane as the interface paints it: each edge on the nearest pixel of the screen. Rounding
 * the width by itself instead could leave a line of the sheet showing beside the page.
 */
function onPixels({ x, y, width, height }: Bounds): Bounds {
  const scale = devicePixelRatio;
  const at = (v: number) => Math.round(v * scale) / scale;
  const [left, top] = [at(x), at(y)];
  return { x: left, y: top, width: at(x + width) - left, height: at(y + height) - top, scale };
}

export function BrowserPane(props: {
  tabId: string;
  surface?: Surface;
  /** Lies under the page, for while there is none to see yet. */
  children?: JSX.Element;
}) {
  let pane!: HTMLDivElement;
  const surface = () => props.surface ?? TAB;
  const [snapshot, setSnapshot] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string>();
  const [attempt, setAttempt] = createSignal(0);
  const error = () => {
    const page = surface().page(props.tabId);
    if (page?.error) return problem(page.error.code, page.url, page.error.message);
    const message = failure();
    return message ? problem("", "", message) : undefined;
  };
  createEffect(() => {
    const id = props.tabId;
    const own = surface();
    attempt();
    setFailure(undefined);
    setSnapshot(null);
    let disposed = false,
      visible = false,
      busy = false,
      frame = 0,
      last = "";
    // Measures on the next frame. Runs only when something may have moved, so
    // an idle window does no work.
    const wake = () => {
      if (!disposed && !frame) frame = requestAnimationFrame(tick);
    };
    const tick = () => {
      frame = 0;
      if (disposed || busy) return;
      const { x, y, width, height } = pane.getBoundingClientRect();
      const covered = overlays() > 0;
      const show =
        !covered && !document.hidden && !error() && width >= 1 && height >= 1 && x >= 0 && y >= 0;
      const sheet = show ? sheetAround(pane) : null;
      // A page that has just become ready is asked to its place again.
      const { ready } = own.page(id) ?? {};
      const at = [x, y, width, height, devicePixelRatio, ready, JSON.stringify(sheet)];
      const key = at.join(",");
      if (show === visible && (!show || last === key)) return;
      // A panel is still on its way out: the page grows once it has gone.
      if (show && visible && settling()) return;
      busy = true;
      void queue(id, async () => {
        if (disposed) return;
        if (!show) {
          if (covered) {
            const still = untrack(pageStill);
            const png = still?.id === id ? still.src : await own.snapshot(id).catch(() => null);
            if (!disposed) setSnapshot(png);
            // The picture is on screen before the page leaves, or the sheet would blink.
            const shown = pane.querySelector("img");
            if (shown?.decode) await shown.decode().catch(() => {});
          }
          await own.hide(id);
        } else {
          // First, so that the page arrives in its shape. The core keeps the two together.
          await roundPage(id, sheet);
          await (visible ? own.move : own.show)(id, onPixels({ x, y, width, height }));
          if (!disposed) setSnapshot(null);
        }
        visible = show;
        last = key;
      })
        .catch((e) => {
          if (!disposed) setFailure(plain(e));
        })
        .finally(() => {
          busy = false;
          wake();
        });
    };
    wake();
    // The pane can move without changing size, for example when the sidebar and
    // right panel change together, so every ancestor is watched too.
    const observer = new ResizeObserver(wake);
    for (let el: Element | null = pane; el; el = el.parentElement) {
      observer.observe(el);
      for (const sibling of el.parentElement?.children ?? []) observer.observe(sibling);
    }
    window.addEventListener("resize", wake);
    document.addEventListener("transitionend", wake);
    createEffect(() => {
      overlays();
      settling();
      error();
      own.page(id)?.ready;
      // With its picture already taken, the page need not wait a frame to step aside.
      if (pageStill()?.id === id) untrack(tick);
      else wake();
    });
    // A change of theme or corners moves nothing, but the page's corners follow it.
    const themed = new MutationObserver(wake);
    themed.observe(document.documentElement, { attributes: true });
    // A slow safety net for moves that no event reports.
    const timer = setInterval(wake, 500);
    const visibility = () => {
      if (document.hidden) {
        void queue(id, async () => {
          await own.hide(id);
          visible = false;
        }).catch(() => {});
      }
      last = "";
      wake();
    };
    document.addEventListener("visibilitychange", visibility);
    onCleanup(() => {
      disposed = true;
      // A page's own menu goes with the page, as when another tab is chosen.
      if (untrack(pageStill)?.id === id) closeMenu(false);
      cancelAnimationFrame(frame);
      clearInterval(timer);
      observer.disconnect();
      themed.disconnect();
      window.removeEventListener("resize", wake);
      document.removeEventListener("transitionend", wake);
      document.removeEventListener("visibilitychange", visibility);
      void queue(id, () => own.hide(id).then(() => {})).catch(() => {});
    });
  });
  async function retry() {
    const id = props.tabId;
    try {
      if (surface().page(id)?.error) await surface().reload(id);
      setAttempt((n) => n + 1);
    } catch (e) {
      setFailure(plain(e));
    }
  }
  return (
    <>
      {/* An app searches with WebView2's own bar. */}
      <Show when={!props.surface}>
        <FindBar tabId={props.tabId} />
      </Show>
      <div ref={pane} class="browser-pane" data-page-id={props.tabId}>
        <Show when={!error() && !snapshot()}>{props.children}</Show>
        <Show when={!error() && snapshot()}>{(src) => <img src={src()} alt="" />}</Show>
        <Show when={error()}>
          {(said) => (
            <div role="alert">
              <h2>{said()[0]}</h2>
              <p>{said()[1]}</p>
              <Button kind="primary" onClick={retry}>
                Try again
              </Button>
            </div>
          )}
        </Show>
      </div>
    </>
  );
}
