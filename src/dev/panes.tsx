/**
 * MOCK PANES. Made-up content where the real pane needs the native app: the web
 * page, files, editor, preview and terminal. Development only.
 */
import { createEffect, For, onCleanup, Show } from "solid-js";
import { FindBar } from "../features/browser/FindBar";
import type { ShellPanes } from "../features/shell";
import { runtime, tabs } from "../lib/app-state";
import { call } from "../lib/ipc";
import { marked, pageText } from "./mock-pages";
import "./panes.css";

const CODE = `import { constituents, type Station } from "./stations";

const MINUTE = 60_000;

/** Height above chart datum, in metres. */
export function heightAt(station: Station, time: number): number {
  let height = station.meanLevel;
  for (const { speed, amplitude, phase } of constituents(station)) {
    const angle = speed * hoursSince(station.epoch, time) - phase;
    height += amplitude * Math.cos(angle);
  }
  return height;
}

/** Walks the curve a minute at a time and keeps the turning points. */
export function turningPoints(station: Station, from: number, to: number) {
  const points: { time: number; height: number }[] = [];
  let before = heightAt(station, from - MINUTE);
  let here = heightAt(station, from);
  for (let time = from; time < to; time += MINUTE) {
    const next = heightAt(station, time + MINUTE);
    if ((here - before) * (next - here) < 0) points.push({ time, height: here });
    before = here;
    here = next;
  }
  return points;
}`.split("\n");

function curve(width: number, height: number): string {
  const points = Array.from({ length: 97 }, (_, i) => {
    const t = i / 4;
    const y = Math.cos((t * 2 * Math.PI) / 12.42) + 0.34 * Math.cos((t * 2 * Math.PI) / 23.93 - 1);
    return `${((i / 96) * width).toFixed(1)},${(height / 2 - (y * height) / 3).toFixed(1)}`;
  });
  return `M${points.join("L")}`;
}

function Curve() {
  return (
    <svg class="mk-curve" viewBox="0 0 640 180" role="img" aria-label="A day of tide heights">
      <path d="M0 90H640" />
      <path d={curve(640, 180)} />
    </svg>
  );
}

function Browser(props: { tabId: string }) {
  const tab = () => tabs.find((t) => t.id === props.tabId);
  const title = () => runtime[props.tabId]?.title || tab()?.title || "";
  createEffect(() => {
    const bounds = { x: 0, y: 0, width: 0, height: 0 };
    const id = props.tabId;
    void call("browser_show", { id, bounds });
    onCleanup(() => void call("browser_hide", { id }));
  });
  const lines = () => pageText(tab()?.url ?? "", title()).slice(1);
  const isMarked = (text: string) => {
    const now = marked();
    return now?.tabId === props.tabId && text.includes(now.text);
  };
  return (
    <>
      <FindBar tabId={props.tabId} />
      <div class="mk-page">
        <article>
          <h1>{title()}</h1>
          <For each={lines()}>
            {([kind, text], i) => (
              <>
                <Show
                  when={kind === "heading"}
                  fallback={<p>{isMarked(text) ? <mark>{text}</mark> : text}</p>}
                >
                  <h2>{text}</h2>
                </Show>
                <Show when={i() === 0}>
                  <Curve />
                </Show>
              </>
            )}
          </For>
        </article>
        <small>Mock page with made-up content</small>
      </div>
    </>
  );
}

const FILES = [
  "src",
  "  chart.ts",
  "  stations.ts",
  "  tide.ts",
  "test",
  "  tide.test.ts",
  "index.html",
  "package.json",
  "README.md",
];

export const mockPanes: Partial<ShellPanes> = {
  browser: Browser,
  preview: () => (
    <div class="mk-page">
      <article>
        <h1>Today’s tide</h1>
        <Curve />
        <p>High water 06:12 and 18:37. Low water 00:01 and 12:24.</p>
      </article>
      <small>Mock preview with made-up content</small>
    </div>
  ),
  files: () => (
    <ul class="mk-files">
      <For each={FILES}>
        {(f) => (
          <li
            data-current={f.trim() === "tide.ts" ? "" : undefined}
            style={{ "padding-left": f.startsWith(" ") ? "24px" : "8px" }}
          >
            {f.trim()}
          </li>
        )}
      </For>
    </ul>
  ),
  editor: () => (
    <div class="mk-editor">
      <For each={CODE}>
        {(line, i) => (
          <div>
            <span>{i() + 1}</span>
            <code>{line || " "}</code>
          </div>
        )}
      </For>
    </div>
  ),
  terminal: () => (
    <pre class="mk-terminal">
      {
        "PS C:\\Projects\\tide-tables> pnpm test\n\n  tide.test.ts  12 passed\n\nPS C:\\Projects\\tide-tables> "
      }
    </pre>
  ),
};
