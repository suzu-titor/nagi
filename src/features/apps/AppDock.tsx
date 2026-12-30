import { createComputed, createEffect, createSignal, onCleanup, Show } from "solid-js";
import { overlays } from "../../lib/app-state";
import { APP_WIDTH } from "../../lib/prefs/apps";
import { type Side, sidebarSide } from "../../lib/prefs/frame";
import { Drawer, modalOpen, panelMotion, Splitter, useAppear } from "../../ui";
import { setCovered } from "../browser/on-screen";
import { arrangement, peek } from "../shell/view";
import { AddApp } from "./AddApp";
import { AppPanel } from "./AppPanel";
import { AppRail } from "./AppRail";
import "./apps.css";
import { knownApp } from "./catalogue";
import { panelFit } from "./model";
import { appById, apps, changeApp, closePanel, openId, panel, setRailOut } from "./state";

const OPEN_AFTER = 80;
const CLOSE_AFTER = 320;

/**
 * The rail and the panel beside it, on one side of the window. CSS places them by that side and
 * Tab follows the eye, so changing sides moves them without remounting anything.
 */
export function AppDock(props: {
  side: Side;
  /** The window's width, which limits the panel's. */
  width: number;
  /** The id of the page that has taken the whole window, if one has. */
  filling: string | null;
}) {
  const app = () => appById(openId());
  const [dragging, setDragging] = createSignal<number>();
  const sized = () => panelFit(props.width, dragging() ?? app()?.width);

  createComputed(() => setCovered(apps().shown && !!panel() && sized().alone));
  onCleanup(() => setCovered(false));

  let sheet: HTMLDivElement | undefined;
  panelMotion({
    open: () => apps().shown && !!panel(),
    active: () => !sized().alone,
    el: () => sheet?.parentElement,
    get edge() {
      return props.side;
    },
  });
  useAppear(() => sheet?.children ?? [], panel);

  const rail = (
    <Show when={apps().shown}>
      <Show when={apps().autoHide && !panel()} fallback={<AppRail side={props.side} />}>
        <Edge side={props.side} />
      </Show>
    </Show>
  );
  const column = (
    <Show when={apps().shown && panel()}>
      <aside
        id="nagi-app-panel"
        class="ap-panel"
        data-side={props.side}
        data-region
        data-app={openId() ?? undefined}
        data-filling={openId() && props.filling === openId() ? "" : undefined}
        aria-label={app()?.title ?? "Add an app"}
        tabIndex={-1}
        data-alone={sized().alone ? "" : undefined}
        style={{ width: sized().alone ? undefined : `${sized().width}px` }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented || modalOpen()) return;
          e.preventDefault();
          const back = openId();
          closePanel();
          document.querySelector<HTMLElement>(`.ap-app[data-id="${back}"]`)?.focus();
        }}
      >
        <div ref={sheet} class="ap-sheet sheet">
          <Show when={panel() === "add"}>
            <AddApp />
          </Show>
          <Show when={openId()} keyed>
            {(id) => <AppPanel id={id} />}
          </Show>
        </div>
      </aside>
    </Show>
  );
  const bar = (
    <Show when={apps().shown && panel() && !sized().alone}>
      <div class="ap-splitter" data-side={props.side}>
        <Splitter
          label="App panel width"
          orientation="vertical"
          value={sized().width}
          min={APP_WIDTH.min}
          max={sized().most}
          invert={props.side === "right"}
          controls="nagi-app-panel"
          onInput={setDragging}
          onCommit={() => {
            const chosen = dragging();
            const open = openId();
            if (chosen !== undefined && open) changeApp(open, { width: Math.round(chosen) });
            setDragging(undefined);
          }}
          onReset={() => setDragging(knownApp(app()?.known ?? null)?.width ?? APP_WIDTH.start)}
        />
      </div>
    </Show>
  );

  return [rail, column, bar];
}

/** A sliver at the window's edge that brings the hidden rail out, for the mouse or the keyboard. */
function Edge(props: { side: Side }) {
  let root!: HTMLDivElement;
  const [out, setOut] = createSignal<"pointer" | "keys">();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => clearTimeout(timer);
  /** A menu or a dialog is open, or the sidebar has come out beside the rail. */
  const busy = () =>
    overlays() > 0 || (peek() !== null && sidebarSide(arrangement()) === props.side);
  const close = () => {
    cancel();
    setOut(undefined);
  };
  const leaving = () => {
    cancel();
    timer = setTimeout(() => (busy() ? leaving() : close()), CLOSE_AFTER);
  };
  createEffect(() => setRailOut(!!out()));
  onCleanup(() => {
    cancel();
    setRailOut(false);
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the pointer and Escape for what it holds
    <div
      ref={root}
      class="ap-edge"
      data-side={props.side}
      onPointerEnter={() => {
        cancel();
        if (!out()) timer = setTimeout(() => setOut("pointer"), OPEN_AFTER);
      }}
      onPointerLeave={() => {
        if (out() === "keys") return;
        if (out()) leaving();
        else cancel();
      }}
      onFocusOut={(e) => {
        if (!busy() && !root.contains(e.relatedTarget as Node | null)) close();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || overlays() > 0 || !out()) return;
        e.preventDefault();
        close();
      }}
    >
      {/* Stays while the rail is out, so that the keyboard never loses its place. */}
      <button
        type="button"
        class="ap-peek"
        aria-label="Show apps"
        onClick={() => {
          // Or the pointer that came to press it would bring the rail out a second time.
          cancel();
          setOut("keys");
          root.querySelector<HTMLElement>(".ap-out button")?.focus({ preventScroll: true });
        }}
      />
      <Drawer of="apps" side={props.side} out={!!out()} class="ap-out">
        <AppRail side={props.side} />
      </Drawer>
    </div>
  );
}
