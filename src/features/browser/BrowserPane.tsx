import { createEffect, createSignal, type JSX, onCleanup, Show, untrack } from "solid-js";
import { overlays, runtime } from "../../lib/app-state";
import type { Bounds } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, closeMenu } from "../../ui";
import { after, play, reducedMotion, settling } from "../../ui/motion";
import { pageStill, stepAside } from "../../ui/overlay";
import "./browser.css";
import { roundPage, sheetAround } from "./corners";
import { FindBar } from "./FindBar";
import {
  forgetLook,
  isUp,
  isWanted,
  lastLook,
  leaves,
  markUp,
  remember,
  want,
  wantedAgain,
} from "./places";
import { onScreen } from "./still";

/** The native page a pane places: a tab's unless told otherwise. */
export interface Surface {
  /** Under the interface if asked. False when the page has drawn nothing yet. */
  show: (id: string, bounds: Bounds, under: boolean) => Promise<unknown>;
  move: (id: string, bounds: Bounds) => Promise<unknown>;
  hide: (id: string) => Promise<unknown>;
  snapshot: (id: string) => Promise<string | null>;
  /** A picture to show when it comes back, if one is worth keeping. */
  keepsake?: (id: string) => Promise<string | null>;
  /** What a kept picture is of, besides the page and its size. It is not shown for anything else. */
  scene?: () => string;
  /** Whether the page still looks as it does in its kept picture. */
  fits?: () => boolean;
  /** Its kept picture fades in, for a page that takes the place of a whole mode. */
  fades?: boolean;
  /** How long it goes on under the interface once it is left, for whoever comes straight back. */
  lingers?: number;
  reload: (id: string) => Promise<unknown>;
  page: (id: string) =>
    | {
        url: string;
        error?: { code: string; message: string } | null;
        ready?: boolean;
        drawn?: boolean;
      }
    | undefined;
}

const TAB: Surface = {
  show: (id, bounds, under) => call("browser_show", { id, bounds, under }),
  move: (id, bounds) => call("browser_set_bounds", { id, bounds }),
  hide: (id) => call("browser_hide", { id }),
  snapshot: (id) => call("browser_snapshot", { id }),
  keepsake: (id) => call("browser_keepsake", { id }),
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
/** Under the interface a page goes on. After this long it is hidden, as nobody looks at it. */
const REST_AFTER = 4000;
/** A picture taken when the button went down is still good for the menu that opens with it. */
const FRESH = 800;
/** The page before stays this long at most, for one that comes and has not drawn. */
const HOLD = 250;
/** One that draws nothing for so long comes up as it is. */
const PATIENCE = 8000;
/** The page that gets the keyboard from the one before once it is up. */
let keyboard: { to: string; at: Element | null } | undefined;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** What opens something over the page: a right click, or a button that says so. */
const opens = (e: PointerEvent) =>
  e.button === 2 ||
  (e.button === 0 &&
    !!(e.target as Element | null)?.closest?.("[aria-haspopup], [aria-expanded], .sh-tools"));
/** The interface has drawn what it was last told, and the frame with it is on its way out. */
const drawn = () =>
  new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
/** A frame that takes longer than this is still being laid out or painted. */
const CALM = 25;
/**
 * The same for a whole mode, whose first frames take long: handed over is not yet on the screen,
 * and what lay under the page before would be seen. Waits for a frame that comes on time.
 */
const settled = async () => {
  await drawn();
  for (let last = performance.now(); ; ) {
    const now = await new Promise<number>((done) =>
      requestAnimationFrame(() => done(performance.now())),
    );
    if (now - last <= CALM) return;
    last = now;
  }
};
const under = (id: string, under: boolean) => call("frame_under", { id, under });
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
        `${message} Someone else could be reading or changing the page.`,
      ];
    case "revoked":
      return [
        `The connection to ${site} isn't safe`,
        `${message} Someone else may be pretending to be this site, so Nagi does not open it.`,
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
  const [opening, setOpening] = createSignal(false);
  const error = () => {
    const page = surface().page(props.tabId);
    if (page?.error) return problem(page.error.code, page.url, page.error.message);
    const message = failure();
    return message ? problem("", "", message) : undefined;
  };
  /** The page this pane has just let go of. It stays until the next one can be seen. */
  let before: { id: string; own: Surface; size: string } | undefined;
  function leave(was: NonNullable<typeof before>, covered: Promise<unknown>, next?: string) {
    leaves(was.id, covered);
    void queue(was.id, async () => {
      await covered;
      if (isWanted(was.id)) return;
      if (isUp(was.id)) {
        const typed = await under(was.id, true);
        markUp(was.id, false);
        // The keys go on to the page that took its place, now or when it is there.
        if (typed && next && was.own === TAB) {
          if (isUp(next)) void call("browser_focus", { id: next }).catch(() => {});
          else keyboard = { to: next, at: document.activeElement };
        }
        // Taking the picture can last longer than the person is away.
        await Promise.race([keepLook(was.id, was.own, was.size), wantedAgain(was.id)]);
        if (was.own.lingers) await Promise.race([pause(was.own.lingers), wantedAgain(was.id)]);
      }
      if (!isWanted(was.id)) await was.own.hide(was.id);
    }).catch(() => {});
  }
  const keepLook = async (id: string, own: Surface, size: string) => {
    const url = own.page(id)?.url;
    const src = (await own.keepsake?.(id).catch(() => null)) ?? null;
    // One that went to another address meanwhile looks like neither.
    if (src && own.page(id) && own.page(id)?.url === url) remember(id, size, src, url);
    else forgetLook(id);
  };
  createEffect(() => {
    const id = props.tabId;
    const own = surface();
    attempt();
    setFailure(undefined);
    const letGo = want(id);
    setOpening(false);
    const waiting = setTimeout(() => {
      if (!isUp(id) && own.page(id)?.url) setOpening(true);
    }, 500);
    let retryUntil = 0,
      tries = 0;
    const shape = () => `${pane.clientWidth}x${pane.clientHeight} ${untrack(() => own.scene?.())}`;
    const size = shape();
    const kept =
      own.keepsake && untrack(() => own.fits?.() ?? true)
        ? lastLook(
            id,
            size,
            untrack(() => own.page(id)?.url),
          )
        : null;
    setSnapshot(kept);
    /** While the picture fades in the page stays under it, or it would cut the fade short. */
    let faded: Promise<void> | undefined;
    if (kept && own.fades && !reducedMotion())
      queueMicrotask(() => {
        const picture = pane.querySelector("img");
        const fade = picture && play(picture, [{ opacity: 0 }, { opacity: 1 }], "--t-tab");
        if (fade) faded = new Promise((done) => after(fade, done));
      });
    let come = () => {};
    const came = new Promise<void>((done) => {
      come = done;
    });
    if (before) leave(before, Promise.race([came, pause(HOLD)]), id);
    before = undefined;
    let disposed = false,
      visible = false,
      // Under the interface, and whether it was put to rest there.
      below = false,
      resting = false,
      restless: ReturnType<typeof setTimeout> | undefined,
      drop: ReturnType<typeof setTimeout> | undefined,
      early: { at: number; png: Promise<string | null> } | null = null,
      aside: (() => void) | undefined,
      busy = false,
      // Until when a page that is here, under the interface, is waited for to draw.
      patience = 0,
      impatient: ReturnType<typeof setTimeout> | undefined,
      seen = size,
      frame = 0,
      last = "";
    const free = () => {
      aside?.();
      aside = undefined;
    };
    /** Shows the page beneath the interface, and brings it up as soon as it has drawn itself. */
    const comeUp = async (place: Bounds, key: string) => {
      const first = !below;
      const drew = await own.show(id, place, true);
      below = true;
      last = key;
      if (disposed) return;
      if (first && drew === false) {
        patience = Date.now() + PATIENCE;
        impatient = setTimeout(wake, PATIENCE);
      }
      if (patience > Date.now() && own.page(id)?.drawn !== true) return;
      const waited = patience > 0;
      patience = 0;
      clearTimeout(impatient);
      if (first || resting || waited) await call("frame_painted", { id }).catch(() => {});
      await faded;
      if (disposed || document.hidden) return;
      // Something has opened meanwhile, and must not have the page over it.
      if (untrack(overlays) > 0) {
        const now = await own.snapshot(id).catch(() => null);
        if (!disposed && now) setSnapshot(now);
        return;
      }
      await under(id, false);
      markUp(id, true);
      const lent = keyboard;
      keyboard = undefined;
      // Unless the person has gone elsewhere with the keyboard in the meantime.
      if (lent?.to === id && document.activeElement === lent.at)
        void call("browser_focus", { id }).catch(() => {});
      come();
      below = false;
      resting = false;
    };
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
      const { ready, drawn } = own.page(id) ?? {};
      const at = [x, y, width, height, devicePixelRatio, ready, JSON.stringify(sheet)];
      const key = at.join(",");
      if (error()) come();
      if (show && patience > Date.now() && drawn !== true && last === key) return;
      const keep = covered && !document.hidden && !error() && width >= 1 && height >= 1;
      if (show === isUp(id) && (show ? visible && last === key : keep || !below)) {
        if (!show) free();
        return;
      }
      // A panel is still on its way out: the page grows once it has gone.
      if (show && visible && settling()) return;
      busy = true;
      void queue(id, async () => {
        if (disposed) return;
        if (!show) {
          clearTimeout(restless);
          clearTimeout(drop);
          if (keep) {
            const still = untrack(pageStill);
            const taken = early && Date.now() - early.at < FRESH ? early.png : null;
            const picture =
              still?.id === id
                ? Promise.resolve(still.src)
                : (taken ?? own.snapshot(id).catch(() => null));
            const png = await Promise.race([picture, pause(250).then(() => null)]);
            early = null;
            if (disposed) return;
            // Another element for another picture, so that its own arrival is what is waited for.
            setSnapshot(null);
            setSnapshot(png);
            // The picture is on screen before the page leaves, or the sheet would blink.
            const shown = pane.querySelector("img");
            if (png && shown) await onScreen(shown);
            await under(id, true);
            markUp(id, false);
            below = true;
            if (!png)
              void picture.then((late) => {
                if (!disposed && below && untrack(overlays) && late) setSnapshot(late);
              });
            restless = setTimeout(() => {
              void queue(id, async () => {
                if (disposed || !below || resting) return;
                resting = true;
                await own.hide(id);
              }).catch(() => {});
            }, REST_AFTER);
          } else {
            await own.hide(id);
            markUp(id, false);
            below = false;
            patience = 0;
          }
        } else {
          clearTimeout(restless);
          const place = onPixels({ x, y, width, height });
          // First, so that the page arrives in its shape. The core keeps the two together.
          await roundPage(id, sheet);
          if (isUp(id)) await (visible ? own.move : own.show)(id, place, false);
          else await comeUp(place, key);
          if (isUp(id)) {
            clearTimeout(waiting);
            setOpening(false);
            retryUntil = 0;
            tries = 0;
            seen = shape();
            // Windows takes a moment to bring the page up. Until then its picture is still seen.
            drop = setTimeout(() => setSnapshot(null), 300);
          }
        }
        visible = show && isUp(id);
        last = key;
      })
        .catch(async (e) => {
          // A live tab can still belong to the window it is leaving.
          if (!disposed && show && !isUp(id) && !own.page(id)?.error) {
            // Another window that starts can hold up a single try for seconds.
            retryUntil ||= Date.now() + 4000;
            if (tries++ < 3 || Date.now() < retryUntil) {
              await pause(200);
              return;
            }
          }
          if (!disposed) setFailure(plain(e));
        })
        .finally(() => {
          busy = false;
          // Something may have opened meanwhile, and that waits for its own turn.
          if (!isUp(id) || !untrack(overlays)) free();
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
    const press = (e: PointerEvent) => {
      if (!visible || busy || !opens(e) || untrack(overlays) > 0) return;
      early = { at: Date.now(), png: own.snapshot(id).catch(() => null) };
    };
    window.addEventListener("pointerdown", press, true);
    createEffect(() => {
      // In the same moment as whatever it is that lies over the page.
      if (overlays() > 0 && (isUp(id) || busy)) aside ??= stepAside();
      settling();
      error();
      own.page(id)?.ready;
      own.page(id)?.drawn;
      isUp(id);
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
          clearTimeout(restless);
          if (isUp(id)) await keepLook(id, own, seen);
          await own.hide(id);
          markUp(id, false);
          patience = 0;
          visible = false;
          below = false;
          resting = false;
        }).catch(() => {});
      }
      last = "";
      wake();
    };
    document.addEventListener("visibilitychange", visibility);
    onCleanup(() => {
      disposed = true;
      clearTimeout(waiting);
      letGo();
      come();
      before = { id, own, size: seen };
      free();
      clearTimeout(impatient);
      clearTimeout(restless);
      clearTimeout(drop);
      window.removeEventListener("pointerdown", press, true);
      // A page's own menu goes with the page, as when another tab is chosen.
      if (untrack(pageStill)?.id === id) closeMenu(false);
      cancelAnimationFrame(frame);
      clearInterval(timer);
      observer.disconnect();
      themed.disconnect();
      window.removeEventListener("resize", wake);
      document.removeEventListener("transitionend", wake);
      document.removeEventListener("visibilitychange", visibility);
    });
  });
  // With no other page to come, what is under this one is what should be seen, once it is drawn.
  onCleanup(() => {
    if (before) leave(before, Promise.race([settled(), pause(HOLD)]));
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
  const goAnyway = () =>
    void call("browser_go_anyway", { id: props.tabId }).catch((e) => setFailure(plain(e)));
  return (
    <>
      {/* An app searches with WebView2's own bar. */}
      <Show when={!props.surface}>
        <FindBar tabId={props.tabId} />
      </Show>
      <div ref={pane} class="browser-pane" data-page-id={props.tabId}>
        <Show when={opening() && !error() && !snapshot() && !props.children}>
          <p role="status">Opening page…</p>
        </Show>
        <Show when={!error() && (!snapshot() || surface().fades)}>{props.children}</Show>
        <Show when={!error() && snapshot()}>
          {(src) => <img src={src()} alt="" decoding="sync" elementtiming="page" />}
        </Show>
        <Show when={error()}>
          {(said) => (
            <div role="alert">
              <h2>{said()[0]}</h2>
              <p>{said()[1]}</p>
              <div class="browser-ways">
                <Button kind="primary" onClick={retry}>
                  Try again
                </Button>
                <Show when={!props.surface && runtime[props.tabId]?.error?.code === "tls"}>
                  <Button kind="quiet" onClick={goAnyway}>
                    Open it anyway
                  </Button>
                </Show>
              </div>
            </div>
          )}
        </Show>
      </div>
    </>
  );
}
