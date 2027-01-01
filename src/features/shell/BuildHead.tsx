import { createSignal, type JSX, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { sidebarSide } from "../../lib/prefs/frame";
import { isAway, isMain } from "../../lib/windows";
import { Button, IconButton, type MenuItem, openMenu } from "../../ui";
import { apps, setShown } from "../apps";
import { conversation, newThread, patchDraft, threadId } from "../conversation";
import { DownloadsButton } from "../settings/downloads/DownloadsButton";
import { userMenu } from "../users/state";
import { modeItems } from "../windows/ModeSwitch";
import { BackgroundButton } from "./BackgroundButton";
import type { ShellController } from "./controller";
import { LAYOUTS, layoutOf } from "./layouts";
import { NoteButton, noteItem } from "./NoteButton";
import { goToLayout } from "./navigate";
import { ProjectTile } from "./ProjectTile";
import { ProjectSettingsDialog } from "./RailDialogs";
import { RenameField } from "./RenameField";
import { openSummary } from "./rail";
import { keysOf } from "./shortcuts";
import { markThread, renameThread, useThreadActions } from "./thread-actions";
import {
  frameOf,
  setGoToFileOpen,
  setScriptsOpen,
  setSearchFilesOpen,
  toggleDetailsCard,
  toggleRightPanel,
  toggleTerminalDrawer,
} from "./tools";
import { arrangement } from "./view";
import { isBrowsing } from "./workspaces";

interface GitSummary {
  branch: string | null;
  changed: number;
}

export function BuildHead(props: {
  shell: ShellController;
  /** Set when the right panel covers the conversation on narrow viewports. */
  covered: boolean;
  narrow: boolean;
  /** Where the conversation column begins, so the breadcrumb aligns with it. */
  sheet: number;
  waiting: number;
  git: GitSummary | null;
  onBack: () => void;
}) {
  let root!: HTMLElement;
  const title = () => conversation.open?.thread.title ?? "New conversation";
  const frame = () => frameOf();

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
      {
        label: "Go to file",
        icon: "file",
        hint: keysOf("buildGoToFile"),
        onSelect: () => setGoToFileOpen(true),
      },
      {
        label: "Search project contents",
        icon: "search",
        hint: keysOf("buildSearchFiles"),
        onSelect: () => setSearchFilesOpen(true),
      },
      {
        label: "Project scripts…",
        icon: "play",
        onSelect: () => setScriptsOpen(true),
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
              hint: keysOf("appRail"),
              onSelect: () => setShown(!apps().shown),
            },
            ...userMenu(),
          ]
        : []),
      { label: "Settings", icon: "settings", onSelect: props.shell.openSettings },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  const [projectSettings, setProjectSettings] = createSignal(false);

  const openThreadMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const summary = openSummary();
    if (!summary) return;
    e.preventDefault();
    const branch = summary.branch ?? props.git?.branch ?? null;
    const headerItems: MenuItem[] = [
      {
        label: "Find in conversation",
        icon: "search",
        hint: keysOf("buildFindThread"),
        onSelect: () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true }));
        },
      },
      ...(branch
        ? [
            {
              label: `New conversation on ${branch}`,
              icon: "branch" as const,
              onSelect: () => {
                void newThread().then(() =>
                  patchDraft({
                    place: { kind: "worktree", branch: null, base: branch, path: null },
                  }),
                );
              },
            },
          ]
        : []),
      ...(workspace()?.path
        ? [
            {
              label: "Project settings…",
              icon: "settings" as const,
              onSelect: () => setProjectSettings(true),
            },
          ]
        : []),
    ];
    actions.menu(e.currentTarget, summary, headerItems);
  };

  const mirrored = () => sidebarSide(arrangement()) === "right";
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
  const renaming = () => naming() || (threadId() !== null && actions.renaming() === threadId());
  const endRename = () => {
    setNaming(false);
    const t = openSummary();
    if (t && actions.renaming()) actions.renamed(t, null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) name?.focus();
    });
  };

  const Breadcrumb = (): JSX.Element => (
    <div class="bf-crumb bw-name">
      <Show when={workspace()}>
        {(w) => (
          <span class="bf-crumb-project">
            <ProjectTile project={w()} small />
            <span class="bf-crumb-pname" dir="auto">
              {w().name}
            </span>
          </span>
        )}
      </Show>
      <span class="bf-crumb-sep" aria-hidden="true">
        /
      </span>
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
              <span class="bw-title bf-crumb-title" dir="auto">
                {title()}
              </span>
            }
          >
            <button
              ref={name}
              type="button"
              class="bw-title bf-crumb-title"
              dir="auto"
              title={`${title()}. Click to rename, right-click for actions.`}
              onClick={() => setNaming(true)}
              onContextMenu={openThreadMenu}
            >
              {title()}
            </button>
          </Show>
        </h1>
      </Show>
      <Show when={conversation.open?.thread.origin !== "build" && conversation.open?.thread.origin}>
        {(origin) => <span class="bf-crumb-tag">From {layoutOf(origin()).label}</span>}
      </Show>
      <Show when={openSummary()?.settled || openSummary()?.archived}>
        <span class="bf-crumb-tag">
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
      <Show when={openSummary()}>
        <IconButton
          icon="down"
          label="Conversation actions"
          aria-haspopup="menu"
          onClick={openThreadMenu}
        />
      </Show>
    </div>
  );

  return (
    <header
      ref={root}
      class="bw-head bf-head"
      data-region="toolbar"
      style={{ "--sheet": `${props.sheet}px` }}
    >
      <Show when={!props.narrow && !mirrored()}>
        <RailButton />
      </Show>
      <span class="bw-lead">
        <BackgroundButton actions={props.shell.actions} />
      </span>
      <Show when={props.covered} fallback={<Breadcrumb />}>
        <Button
          kind="quiet"
          icon="back"
          class="bw-back"
          aria-label={
            props.waiting > 0
              ? `Back to conversation, ${props.waiting} waiting`
              : "Back to conversation"
          }
          onClick={() => props.onBack()}
        >
          {props.narrow
            ? "Back"
            : props.waiting > 0
              ? `Back to conversation, ${props.waiting} waiting`
              : "Back to conversation"}
        </Button>
      </Show>
      <div class="bw-end bf-end">
        <Show when={!props.narrow || !props.covered}>
          <DownloadsButton />
        </Show>
        <Show when={!props.narrow}>
          <NoteButton />
        </Show>
        <div class="bf-panel-controls" role="toolbar" aria-label="Panel controls">
          <Show when={!props.narrow}>
            <IconButton
              icon="panelDetails"
              label="Details"
              keys={keysOf("buildDetails")}
              aria-pressed={frame().detailsOpen}
              onClick={toggleDetailsCard}
            />
          </Show>
          <IconButton
            icon="panelBottom"
            label="Terminal"
            keys={keysOf("buildTerminal")}
            aria-pressed={frame().terminalOpen}
            onClick={toggleTerminalDrawer}
          />
          <span class="bf-panel-btn-wrap">
            <IconButton
              icon="panelRight"
              label="Right panel"
              keys={keysOf("buildPanel")}
              aria-pressed={frame().panelOpen}
              onClick={toggleRightPanel}
            />
            <Show when={(props.git?.changed ?? 0) > 0 && !frame().panelOpen}>
              <span class="bf-panel-dot" aria-hidden="true" />
            </Show>
          </span>
        </div>
        <IconButton icon="more" label="More" aria-haspopup="menu" onClick={more} />
        <Show when={!props.narrow && mirrored()}>
          <RailButton />
        </Show>
      </div>
      <actions.Confirm />
      <ProjectSettingsDialog
        project={projectSettings() ? (workspace() ?? null) : null}
        onClose={() => setProjectSettings(false)}
      />
    </header>
  );
}
