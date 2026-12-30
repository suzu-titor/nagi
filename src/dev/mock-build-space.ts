/**
 * MOCK BUILD. A drawing that stands for the page of Build, which is a window of its own over the
 * interface. It comes, goes and answers about as fast as the real one, so that coming to Build
 * can be looked at. Development only.
 */
import { emit } from "@tauri-apps/api/event";
import type { T3Status } from "../lib/commands/t3";
import type { Bounds } from "../lib/contracts";
import { type Handlers, start } from "./mock-tools";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function drawing({ width, height }: Bounds): string {
  const style = getComputedStyle(document.documentElement);
  const of = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const row = (x: number, y: number, long: number, part: string) =>
    `<rect x="${x}" y="${y}" width="${long}" height="10" rx="5" style="fill:${of(part)}"/>`;
  const list = [0, 1, 2, 3, 4].map((i) => row(24, 40 + i * 34, 150 - i * 12, "ink-3"));
  const talk = [0, 1, 2, 3, 4, 5, 6].map((i) => row(340, 70 + i * 30, 520 - i * 38, "ink-2"));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<rect width="100%" height="100%" style="fill:${of("chrome")}"/>
<rect x="256" width="${width - 256}" height="${height - 8}" rx="14" style="fill:${of("surface")}"/>
${list.join("")}${talk.join("")}
<rect x="340" y="${height - 130}" width="560" height="92" rx="16" style="fill:${of("field")}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** ?buildpage=1 has Build at hand, ?buildpage=slow only after a while, as at a first start. */
export function buildSpaceHandlers(): Handlers {
  const how = start.get("buildpage");
  if (!how) return { t3_here: () => false };
  let status: T3Status = { state: "off", message: null };
  let place: Bounds = { x: 0, y: 0, width: 0, height: 0, scale: 1 };
  let page: HTMLElement | undefined;
  let ready = false;
  const put = (bounds: Bounds) => {
    place = bounds;
    if (!page) return;
    const { x, y, width, height } = bounds;
    page.style.cssText += `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    page.style.backgroundImage = `url("${drawing(bounds)}")`;
  };
  const later = <T>(ms: number, what: () => T) => pause(ms).then(what) as never;
  return {
    t3_here: () => true,
    t3_look: () => null,
    t3_status: () => status,
    t3_threads: () => [],
    t3_go: () => null,
    t3_focus: () => null,
    t3_sidebar: () => null,
    t3_settings: () => null,
    t3_ready: () => ready,
    t3_peek: () => null,
    t3_ensure: () => {
      status = { state: "starting", message: null };
      void emit("t3:status", status);
      return later(how === "slow" ? 4000 : 100, () => {
        status = { state: "ready", message: null };
        void emit("t3:status", status);
        return status;
      });
    },
    t3_show: ({ bounds }) => {
      if (!page) {
        page = document.createElement("div");
        page.dataset.mockPage = "";
        // The real one is over the interface while it is up.
        page.style.cssText = "position:fixed;z-index:4;visibility:hidden";
        // The real one has the switch of modes in it.
        page.onclick = () => void emit("t3:mode", { mode: "browse" });
        document.body.append(page);
        setTimeout(() => {
          ready = true;
          void emit("t3:view", { ready });
        }, 400);
      }
      put(bounds);
      return later(15, () => ready);
    },
    t3_bounds: ({ bounds }) => {
      put(bounds);
      return null;
    },
    t3_hide: () => null,
    t3_snapshot: () => later(120, () => drawing(place)),
    t3_keepsake: () => later(60, () => drawing(place)),
    frame_under: ({ id, under }) =>
      later(5, () => {
        if (id === "build-view" && page) page.style.visibility = under ? "hidden" : "visible";
        return false;
      }),
  };
}
