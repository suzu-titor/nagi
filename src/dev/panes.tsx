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
      <div class="mk-page" data-page-id={props.tabId}>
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
};
