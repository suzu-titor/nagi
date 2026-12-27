import { createSignal, For, type JSX, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { sidebarSide } from "../../lib/prefs/frame";
import { isAway, isMain } from "../../lib/windows";
import { Button, Icon, IconButton, type MenuItem, openMenu, useGlide } from "../../ui";
import { apps, setShown } from "../apps";
import { conversation, threadId } from "../conversation";
import { DownloadsButton } from "../settings/downloads/DownloadsButton";
import { userMenu } from "../users/state";
import { modeItems } from "../windows/ModeSwitch";
import { BackgroundButton } from "./BackgroundButton";
import type { ShellController } from "./controller";
import { LAYOUTS, layoutOf } from "./layouts";
import { NoteButton, noteItem } from "./NoteButton";
import { goToLayout } from "./navigate";
import { RenameField } from "./RenameField";
import { openSummary } from "./rail";
import { keysOf } from "./shortcuts";
import { markThread, renameThread, useThreadActions } from "./thread-actions";
import { TOOLS, toolLabel } from "./tools";
import { arrangement, toggleTool } from "./view";
import { isBrowsing } from "./workspaces";

interface GitSummary {
  branch: string | null;
  changed: number;
}

/** The tools as words. Pressing the open one closes it. Arrow keys move between them. */
function ToolBar(props: { changed: number }) {
  let root!: HTMLDivElement;
  const [at, setAt] = createSignal(0);
  useGlide(
    () => root,
    () => session.buildTool,
    '[aria-pressed="true"]',
  );
  const focusable = () => {
    const open = TOOLS.findIndex((t) => t.value === session.buildTool);
    return open >= 0 ? open : at();
  };
  const move = (e: KeyboardEvent) => {
    const rows = [...root.querySelectorAll<HTMLElement>("button")];
    const from = rows.indexOf(document.activeElement as HTMLElement);
    const to = {
      ArrowRight: (from + 1) % rows.length,
      ArrowLeft: (from - 1 + rows.length) % rows.length,
      Home: 0,
      End: rows.length - 1,
    }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    setAt(to);
    rows[to]?.focus();
  };
  return (
    <div ref={root} class="bw-tools" role="toolbar" aria-label="Tools" onKeyDown={move}>
      <For each={TOOLS}>
        {(tool, i) => (
          <button
            type="button"
            aria-pressed={session.buildTool === tool.value}
            tabIndex={i() === focusable() ? 0 : -1}
            onFocus={() => setAt(i())}
            onClick={() => toggleTool(tool.value)}
          >
            {tool.label}
            <Show when={tool.value === "changes" && props.changed > 0}>
              <span class="bw-count">{props.changed}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

function ToolMenu(props: { changed: number }) {
  const open = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Tools",
      TOOLS.map((t) => ({
        label: t.label,
        checked: session.buildTool === t.value,
        hint: t.value === "changes" && props.changed > 0 ? String(props.changed) : undefined,
        onSelect: () => toggleTool(t.value),
      })),
      "end",
    );
  return (
    <button type="button" class="bw-menu" aria-haspopup="menu" onClick={open}>
      {session.buildTool ? toolLabel(session.buildTool) : "Tools"}
      <Icon name="down" size={12} />
    </button>
  );
}

export function BuildHead(props: {
  shell: ShellController;
  /** Set when the tool covers the conversation, so there has to be a way back. */
  covered: boolean;
  /** Set when the row of tools would not fit. */
  compact: boolean;
  narrow: boolean;
  /** Where the conversation's sheet begins, so its name stands over it. */
  sheet: number;
  waiting: number;
  git: GitSummary | null;
  onBack: () => void;
}) {
  let root!: HTMLElement;
  const title = () => conversation.open?.thread.title ?? "New conversation";

  const actions = useThreadActions({
    actions: () => props.shell.actions,
    root: () => root,
    rows: () => [],
    empty: () => name,
  });
  const more = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const at = e.currentTarget;
    const summary = openSummary();
    const items: MenuItem[] = [
      {
        label: "Search commands",
        icon: "search",
        hint: keysOf("palette"),
        onSelect: () => props.shell.setPalette(true),
      },
      noteItem(),
      ...(summary
        ? [
            {
              label: "This conversation…",
              icon: "agent" as const,
              onSelect: () => actions.menu(at, summary),
            },
          ]
        : []),
      "separator",
      { heading: "Layout" },
      ...LAYOUTS.map((l) => ({
        label: l.label,
        icon: l.icon,
        checked: l.value === session.layout,
        hint: isAway(l.value) && isMain() ? "In its own window" : undefined,
        onSelect: () => void goToLayout(l.value),
      })),
      ...modeItems("build"),
      "separator",
      ...(isMain()
        ? [
            {
              label: isBrowsing(workspace()) ? "Go to the start screen" : "Close project",
              icon: "home" as const,
              onSelect: props.shell.closeProject,
            },
            {
              label: apps().shown ? "Hide app rail" : "Show app rail",
              icon: "rail" as const,
              hint: "Ctrl+Alt+0",
              onSelect: () => setShown(!apps().shown),
            },
            ...userMenu(),
          ]
        : []),
      { label: "Settings", icon: "settings", onSelect: props.shell.openSettings },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  const mirrored = () => sidebarSide(arrangement()) === "right";
  /** At the sidebar's own end of the bar, as in Browse. */
  const RailButton = () => (
    <IconButton
      icon="rail"
      label={props.shell.railOpen() ? "Hide sidebar" : "Show sidebar"}
      keys={keysOf("rail")}
      aria-expanded={props.shell.railOpen()}
      aria-controls="nagi-rail"
      onClick={props.shell.toggleRail}
    />
  );

  let name: HTMLButtonElement | undefined;
  const [naming, setNaming] = createSignal(false);
  /** Asked for by pressing the name, or from the menu. */
  const renaming = () => naming() || (threadId() !== null && actions.renaming() === threadId());
  const endRename = () => {
    setNaming(false);
    const t = openSummary();
    if (t && actions.renaming()) actions.renamed(t, null);
    // Enter and Escape drop the keyboard with the field. A click elsewhere keeps it.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) name?.focus();
    });
  };

  const Name = (): JSX.Element => (
    <div class="bw-name">
      <Show
        when={!renaming()}
        fallback={
          <RenameField
            title={title()}
            onDone={(next) => {
              endRename();
              const id = threadId();
              if (next && id) void renameThread(id, next);
            }}
          />
        }
      >
        <h1>
          <Show
            when={threadId()}
            fallback={
              <span class="bw-title" dir="auto">
                {title()}
              </span>
            }
          >
            <button
              ref={name}
              type="button"
              class="bw-title"
              dir="auto"
              title={`${title()}. Press to rename.`}
              onClick={() => setNaming(true)}
            >
              {title()}
            </button>
          </Show>
        </h1>
      </Show>
      <p class="bw-where">
        <span dir="auto">{workspace()?.name}</span>
        <Show
          when={conversation.open?.thread.origin !== "build" && conversation.open?.thread.origin}
        >
          {(origin) => <span>From {layoutOf(origin()).label}</span>}
        </Show>
        <Show when={props.git?.branch}>
          {(branch) => <span class="bw-branch">{branch()}</span>}
        </Show>
        <Show when={openSummary()?.settled || openSummary()?.archived}>
          <span>
            {openSummary()?.archived ? "Archived" : "Settled"}{" "}
            <button
              type="button"
              class="cv-link"
              onClick={() => {
                const t = openSummary();
                if (t) void markThread(t, "restore");
              }}
            >
              Restore
            </button>
          </span>
        </Show>
      </p>
    </div>
  );

  return (
    <header
      ref={root}
      class="bw-head"
      data-region="toolbar"
      style={{ "--sheet": `${props.sheet}px` }}
    >
      <Show when={!props.narrow && !mirrored()}>
        <RailButton />
      </Show>
      <span class="bw-lead">
        <BackgroundButton actions={props.shell.actions} />
      </span>
      <Show when={props.covered} fallback={<Name />}>
        <Button kind="quiet" icon="back" class="bw-back" onClick={() => props.onBack()}>
          {props.waiting > 0
            ? `Back to conversation, ${props.waiting} waiting`
            : "Back to conversation"}
        </Button>
      </Show>
      <div class="bw-end">
        <DownloadsButton />
        <Show when={!props.narrow}>
          <NoteButton />
        </Show>
        <Show when={!props.compact} fallback={<ToolMenu changed={props.git?.changed ?? 0} />}>
          <ToolBar changed={props.git?.changed ?? 0} />
        </Show>
        <IconButton icon="more" label="More" aria-haspopup="menu" onClick={more} />
        <Show when={!props.narrow && mirrored()}>
          <RailButton />
        </Show>
      </div>
      <actions.Confirm />
    </header>
  );
}
