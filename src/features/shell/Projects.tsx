/**
 * The projects of a mode in Browse's sidebar. Each is a container that folds; the one that is
 * open lies on a tray in its colour with its tabs on it. What belongs to no project stands below.
 */
import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { type Arrival, workspace, workspaces } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { Icon, IconButton, openMenu, play } from "../../ui";
import { newTabMenu } from "../incognito/open";
import {
  addProject,
  INTERNET,
  lookOf,
  moveToMode,
  projectsOf,
  SpaceMark,
  setEditing,
  spaceHere,
} from "../spaces";
import { foldProject, orderProjects, stepped } from "../spaces/state";
import { inShort, mostPressing, SIGN, workIn } from "./at-work";
import { attempt } from "./data";
import { PlaceTabs } from "./PlaceTabs";
import { setTarget, tabsIn, target, under, usePlaces } from "./places";
import { projectItems } from "./project-menu";
import { StateGlyph } from "./StateGlyph";
import { keysOf } from "./shortcuts";
import { TabList } from "./TabList";
import type { ShellActions } from "./types";
import { enterHome, enterProject } from "./way-back";

const DRAG_START = 5;
/** Rows the arrow keys go through, whichever project they are in. */
const ROWS = ".pj-main, [data-line]";
const BROWSE: Arrival = { layout: "browse" };

/** A sign for who is at work in a project, with the same in words. */
function WorkSign(props: { id: string }) {
  const work = createMemo(() => workIn(props.id));
  return (
    <Show when={mostPressing(work())}>
      {(key) => (
        <span class="pj-work" title={inShort(work())}>
          <StateGlyph state={SIGN[key()]} unread={key() === "finished" || key() === "stopped"} />
          <span class="ui-hidden">{inShort(work())}</span>
        </span>
      )}
    </Show>
  );
}

export function Projects(props: {
  actions: ShellActions;
  /** The tabs are along the top, so here are only the projects. */
  tabsAbove?: boolean;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onTrust: () => void;
}) {
  let root!: HTMLDivElement;
  usePlaces();
  const space = () => spaceHere();
  const ids = createMemo(() => {
    const now = space();
    return now ? projectsOf(now).map((p) => p.id) : [];
  });
  const [said, setSaid] = createSignal("");
  const [held, setHeld] = createSignal<{ id: string; by: number; before: string | null } | null>(
    null,
  );
  /** The project that a lifted one would come after, at the very end. */
  const lands = () => {
    const now = held();
    if (!now || now.before || target()) return null;
    return ids().findLast((id) => id !== now.id) ?? null;
  };
  let dragged = false;

  const rows = () => [...root.querySelectorAll<HTMLElement>(ROWS)];
  const step = (from: Element | null, by: 1 | -1) => {
    const all = rows();
    all[all.indexOf(from as HTMLElement) + by]?.focus();
  };
  const head = (id: string) =>
    root.querySelector<HTMLElement>(`[data-project="${CSS.escape(id)}"] .pj-main`);
  const reorder = (project: Workspace, next: string[] | null) => {
    if (!next) return;
    void attempt("Couldn't save that order", () => orderProjects(next));
    setSaid(`${project.name} is number ${next.indexOf(project.id) + 1} of ${next.length}`);
    queueMicrotask(() => head(project.id)?.focus());
  };

  /** Lifted, a project goes between two others, or up to another mode. */
  const lift = (e: PointerEvent, project: Workspace) => {
    dragged = false;
    if (e.button !== 0) return;
    const { id } = project;
    /** Where every other project ends up being before, by its middle. */
    let middles: { id: string; at: number }[] = [];
    const from = space()?.id ?? "";
    const move = (m: PointerEvent) => {
      const by = m.clientY - e.clientY;
      if (!dragged) {
        if (Math.hypot(by, m.clientX - e.clientX) < DRAG_START) return;
        dragged = true;
        middles = ids()
          .filter((other) => other !== id)
          .map((other) => {
            const box = root
              .querySelector(`[data-project="${CSS.escape(other)}"]`)
              ?.getBoundingClientRect();
            return { id: other, at: box ? box.top + box.height / 2 : 0 };
          });
      }
      const mode = under(m, "project", from);
      setTarget(mode);
      const before = mode ? null : (middles.find((o) => m.clientY < o.at)?.id ?? null);
      setHeld({ id, by, before });
    };
    const end = (m: Event) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      removeEventListener("keydown", giveUp, true);
      const [mode, now] = [target(), held()];
      setHeld(null);
      setTarget(null);
      const went = dragged;
      // The click that ends this comes first, and is not one.
      setTimeout(() => {
        dragged = false;
      });
      if (!went || m.type !== "pointerup") return;
      if (mode) return void moveToMode(project, mode);
      const rest = ids().filter((other) => other !== id);
      const at = now?.before ? rest.indexOf(now.before) : rest.length;
      rest.splice(at, 0, id);
      if (rest.join() !== ids().join()) reorder(project, rest);
    };
    const giveUp = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !dragged) return;
      k.preventDefault();
      k.stopPropagation();
      end(k);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    addEventListener("keydown", giveUp, true);
  };

  /** The open one shows its live tabs, another one what it was left with. */
  const Tabs = (p: { id: string; name: string; onOpen: (tabId: string) => void }) => (
    <Show
      when={workspace()?.id === p.id}
      fallback={
        <PlaceTabs
          id={p.id}
          name={p.name}
          actions={props.actions}
          onOpen={p.onOpen}
          onStep={step}
        />
      }
    >
      <TabList
        onSelect={props.onSelectTab}
        actions={props.actions}
        onBeyond={(by) => step(document.activeElement, by)}
      />
    </Show>
  );
  const NewTab = () => (
    <IconButton
      icon="plus"
      class="pj-new"
      label="New tab"
      keys={keysOf("newTab")}
      onContextMenu={(e) => newTabMenu(e, props.onNewTab)}
      onClick={() => props.onNewTab()}
    />
  );

  /**
   * Open or closed. The project on screen opens by itself and closes again with it; only the
   * arrow beside a name makes another one stay open.
   */
  const Holder = (p: {
    id: string;
    name: string;
    tint?: string;
    mark?: JSX.Element;
    folded: boolean;
    onFold?: (folded: boolean) => void;
    onGo: () => void;
    onOpenTab: (tabId: string) => void;
    onMenu?: (at: HTMLElement | MouseEvent) => void;
    onKey?: (e: KeyboardEvent) => void;
    onLift?: (e: PointerEvent) => void;
  }) => {
    let body: HTMLDivElement | undefined;
    const active = () => workspace()?.id === p.id;
    const [shut, setShut] = createSignal(false);
    createEffect(on(active, () => setShut(false), { defer: true }));
    const open = () => !props.tabsAbove && (active() ? !shut() : !p.folded);
    const fold = (folded: boolean) => {
      if (props.tabsAbove) return;
      if (active()) setShut(folded);
      else if (p.onFold) p.onFold(folded);
      else if (!folded) p.onGo();
      if (!folded) {
        queueMicrotask(() => body && play(body, [{ opacity: 0 }, { opacity: 1 }], "--t-tab"));
      }
    };
    const count = () => tabsIn(p.id).length;
    const key = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
      const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      const plain = !e.altKey && !e.ctrlKey && !e.shiftKey;
      if (by && plain) step(e.currentTarget, by);
      else if (plain && e.key === "ArrowRight" && !open()) fold(false);
      else if (plain && e.key === "ArrowRight") step(e.currentTarget, 1);
      else if (plain && e.key === "ArrowLeft" && open()) fold(true);
      else if (plain && e.key === "Home") rows()[0]?.focus();
      else if (plain && e.key === "End") rows().at(-1)?.focus();
      else return p.onKey?.(e);
      e.preventDefault();
    };
    return (
      <section
        class="pj"
        data-place={p.id}
        data-project={p.tint ? p.id : undefined}
        data-tint={p.tint}
        data-active={active() ? "" : undefined}
        data-open={open() ? "" : undefined}
        data-over={target() === p.id ? "" : undefined}
        data-lifted={held()?.id === p.id ? "" : undefined}
        data-before={held()?.before === p.id ? "" : undefined}
        data-after={lands() === p.id ? "" : undefined}
        style={{ transform: held()?.id === p.id ? `translateY(${held()?.by}px)` : undefined }}
        aria-label={p.name}
      >
        <header class="pj-head">
          <button
            type="button"
            class="pj-main"
            data-place-name={p.name}
            aria-expanded={props.tabsAbove ? undefined : open()}
            aria-current={active() ? "true" : undefined}
            aria-keyshortcuts={p.onLift ? "Alt+ArrowUp Alt+ArrowDown F2" : undefined}
            tabIndex={active() ? 0 : -1}
            title={p.name}
            onPointerDown={(e) => p.onLift?.(e)}
            onClick={() => {
              if (dragged) return;
              if (active()) fold(open());
              else p.onGo();
            }}
            onContextMenu={(e) => p.onMenu?.(e)}
            onKeyDown={key}
          >
            {p.mark}
            <span class="sb-label" dir="auto">
              {p.name}
            </span>
            <Show when={!active()}>
              <WorkSign id={p.id} />
            </Show>
            <Show when={!active() && count() > 0}>
              <span class="pj-count">
                {count()}
                <span class="ui-hidden">{count() === 1 ? " tab" : " tabs"}</span>
              </span>
            </Show>
          </button>
          <span class="pj-tools">
            <Show when={p.onMenu}>
              {(menu) => (
                <IconButton
                  icon="more"
                  size={14}
                  label={`More for ${p.name}`}
                  aria-haspopup="menu"
                  tabIndex={-1}
                  onClick={(e) => menu()(e.currentTarget)}
                />
              )}
            </Show>
            <Show when={!active() && p.onFold && !props.tabsAbove}>
              <IconButton
                icon={open() ? "down" : "right"}
                size={13}
                label={`${open() ? "Hide" : "Show"} the tabs of ${p.name}`}
                tabIndex={-1}
                onClick={() => fold(open())}
              />
            </Show>
          </span>
          <Show when={active() && !props.tabsAbove}>
            <NewTab />
          </Show>
        </header>
        <Show when={open()}>
          <div ref={body} class="pj-tabs">
            <Tabs id={p.id} name={p.name} onOpen={p.onOpenTab} />
          </div>
        </Show>
      </section>
    );
  };

  const Project = (p: { project: Workspace }) => {
    const { id } = p.project;
    const go = (at: Arrival) => void enterProject(p.project, props.actions, at);
    const menu = (at: HTMLElement | MouseEvent) =>
      openMenu(at, p.project.name, projectItems(p.project, props));
    return (
      <Holder
        id={id}
        name={p.project.name}
        tint={lookOf(id).tint}
        mark={<SpaceMark space={lookOf(id)} />}
        folded={lookOf(id).folded}
        onFold={(folded) => void attempt("Couldn't save that", () => foldProject(id, folded))}
        onGo={() => go(BROWSE)}
        onOpenTab={(tabId) => go({ ...BROWSE, tabId })}
        onMenu={menu}
        onLift={(e) => lift(e, p.project)}
        onKey={(e) => {
          const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (by && e.altKey) reorder(p.project, stepped(ids(), id, by));
          else if (e.key === "F2") setEditing({ project: p.project });
          else return;
          e.preventDefault();
        }}
      />
    );
  };

  return (
    <div ref={root} class="sb-places" data-dragging={held() ? "" : undefined}>
      <Show when={space() && space()?.id !== INTERNET}>
        <For each={ids()}>
          {(id) => (
            <Show when={workspaces().find((w) => w.id === id)}>
              {(project) => <Project project={project()} />}
            </Show>
          )}
        </For>
        <Show when={ids().length === 0}>
          <button
            type="button"
            class="pj-add"
            onClick={() => void addProject(space(), props.actions)}
          >
            <Icon name="folderPlus" size={15} />
            Add a project
          </button>
        </Show>
      </Show>
      {/* Tabs are never out of reach, even if the modes could not be read. */}
      <Show when={!space() && !props.tabsAbove}>
        <TabList onSelect={props.onSelectTab} actions={props.actions} />
      </Show>
      <Show when={!(props.tabsAbove && space()?.id === INTERNET) && space()}>
        {(now) => (
          <Holder
            id={now().homeId ?? (workspace()?.path === null ? workspace()?.id : undefined) ?? ""}
            name={now().id === INTERNET ? "Tabs" : "No project"}
            folded
            onGo={() => void enterHome(now(), props.actions, BROWSE)}
            onOpenTab={(tabId) => void enterHome(now(), props.actions, { ...BROWSE, tabId })}
          />
        )}
      </Show>
      <Show when={space()?.id === INTERNET}>
        <p class="pj-note">Conversations here are kept until Nagi closes.</p>
      </Show>
      <p class="ui-hidden" role="status">
        {said()}
      </p>
    </div>
  );
}
