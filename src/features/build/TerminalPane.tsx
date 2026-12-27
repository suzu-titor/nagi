import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { createEffect, createSignal, onCleanup, onMount, Show, on as track } from "solid-js";
import { workspace } from "../../lib/app-state";
import { call, on } from "../../lib/ipc";
import { isAway } from "../../lib/windows";
import { reducedMotion } from "../../ui/motion";
import { painted } from "../themes/appearance";

const stopAll = (stops: (() => void)[]) => {
  for (const stop of stops) stop();
};

function Shell(props: { workspaceId: string }) {
  let host!: HTMLDivElement;
  const [ended, setEnded] = createSignal<string | null>(null);
  const term = new Terminal({
    // Prompts are often coloured for dark backgrounds only.
    minimumContrastRatio: 4.5,
    fontFamily: '"JetBrains Mono Variable", Consolas, monospace',
    fontSize: 13,
    cursorBlink: !reducedMotion(),
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  let id: string | undefined;
  let gone = false;
  // Output can arrive before terminal_open returns the id it belongs to.
  const early: { id: string; data: string; at: number }[] = [];
  /** What is shown again may ask the terminal something that was answered long ago. */
  let again = false;

  const colours = () => {
    const css = getComputedStyle(document.documentElement);
    const get = (name: string) => css.getPropertyValue(name).trim();
    term.options.theme = {
      background: get("--surface"),
      foreground: get("--ink"),
      cursor: get("--ink"),
      selectionBackground: get("--selection"),
    };
    term.options.cursorBlink = !reducedMotion();
    // The usual size times the person's text size.
    const size = Math.round(13 * (Number(get("--text-scale")) || 1));
    if (size === term.options.fontSize) return;
    term.options.fontSize = size;
    if (host.clientHeight > 0) fit.fit();
  };

  const start = async () => {
    setEnded(null);
    try {
      const opened = await call("terminal_open", {
        workspaceId: props.workspaceId,
        cols: term.cols,
        rows: term.rows,
      });
      if (gone) return void call("terminal_close", { id: opened.id });
      id = opened.id;
      if (opened.text) {
        again = true;
        term.reset();
        term.write(opened.text, () => {
          again = false;
        });
      }
      for (const e of early.splice(0)) {
        if (e.id === id && e.at > opened.at) term.write(e.data);
      }
      void call("terminal_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
    } catch (e) {
      setEnded(e instanceof Error ? e.message : String(e));
    }
  };

  onMount(async () => {
    const stops = await Promise.all([
      on("terminal:data", (e) => {
        if (e.id === id) term.write(e.data);
        else if (!id && !isAway("build")) early.push(e);
      }),
      on("terminal:taken", (e) => {
        if (e.id !== id) return;
        id = undefined;
        term.reset();
      }),
      on("terminal:exit", (e) => {
        if (e.id !== id) return;
        id = undefined;
        setEnded("The terminal ended.");
      }),
    ]);
    if (gone) return stopAll(stops);
    release = () => stopAll(stops);
    colours();
    term.open(host);
    fit.fit();
    term.onData((data) => {
      if (id && !again) void call("terminal_write", { id, data }).catch(() => {});
    });
    term.onResize((s) => id && void call("terminal_resize", { id, ...s }).catch(() => {}));
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => host.clientHeight > 0 && fit.fit());
    });
    observer.observe(host);
    onGone = () => observer.disconnect();
    await start();
  });
  // Back from a window of its own, Build has its terminal with it.
  createEffect(
    track(
      () => isAway("build"),
      (away) => {
        if (!away && !id) void start();
      },
      { defer: true },
    ),
  );
  let release = () => {};
  let onGone = () => {};
  createEffect(
    track(
      () => painted(),
      () => requestAnimationFrame(colours),
    ),
  );
  onCleanup(() => {
    gone = true;
    release();
    onGone();
    if (id) void call("terminal_close", { id }).catch(() => {});
    term.dispose();
  });

  return (
    <>
      <Show when={ended()}>
        <div class="build-notice" role="status">
          <span>{ended()}</span>
          <button type="button" class="build-link" onClick={() => void start()}>
            Start a new one
          </button>
        </div>
      </Show>
      <div ref={host} class="build-terminal" />
    </>
  );
}

export function TerminalPane() {
  return (
    <section class="build-fill" aria-label="Terminal">
      <Show when={workspace()?.path && workspace()?.id} keyed>
        {(id) => <Shell workspaceId={id} />}
      </Show>
    </section>
  );
}
