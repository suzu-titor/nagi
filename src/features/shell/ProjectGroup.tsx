import { For, type JSX, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ThreadSummary, Workspace } from "../../lib/contracts";
import { Button, Icon, IconButton, type MenuItem, openMenu } from "../../ui";
import { iconOf, spaceOf } from "../spaces";
import { attempt, setTrusted } from "./data";
import { ProjectTile } from "./ProjectTile";
import { chooseLogo, fold, lookOf, setLogo } from "./rail";
import { StateGlyph } from "./StateGlyph";
import { isWorking, needsYou, type RailGroup, type ThreadState } from "./threads";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";

/** Conversations shown before "Show more". One that needs the person is never left out. */
export const FIRST = 8;

/** One project: its name, branch and what goes on in it, then its conversations. */
export function ProjectGroup(props: {
  group: RailGroup;
  /** What is shown of them. */
  rows: ThreadSummary[];
  state: (t: ThreadSummary) => ThreadState;
  /** A search shows what it found, folded or not. */
  open: boolean;
  /** Counts everything in the project, whatever is filtered out. */
  all: ThreadSummary[];
  reachable: (id: string) => boolean;
  onFocus: (id: string) => void;
  onNew: () => void;
  onSwitch: () => void;
  onTrust: () => void;
  onOpenProject: () => void;
  onSettings?: (project: Workspace) => void;
  onMore: () => void;
  onFewer: (() => void) | null;
  actions: Pick<ShellActions, "closeWorkspace">;
  /** Said when the list has nothing of this project. */
  nothing: string;
  children: (t: ThreadSummary) => JSX.Element;
}) {
  const project = () => props.group.project;
  const here = () => project().id === workspace()?.id;
  const look = () => lookOf(project().id);
  const count = (test: (s: ThreadState) => boolean) =>
    props.all.filter((t) => test(props.state(t))).length;
  const working = () => count(isWorking);
  const needs = () => (props.open ? 0 : count(needsYou));
  const hidden = () => props.group.threads.length - props.rows.length;

  const spaceIcon = () => {
    const space = spaceOf(project());
    return space ? iconOf(space) : "browse";
  };

  const menu = (at: MouseEvent | HTMLElement) => {
    const w = project();
    const items: MenuItem[] = [
      { label: "New conversation", icon: "plus", onSelect: () => props.onNew() },
      ...(here()
        ? []
        : [{ label: "Go to this project", icon: "folder" as const, onSelect: props.onSwitch }]),
      ...(isBrowsing(w)
        ? []
        : [
            "separator" as const,
            ...(props.onSettings
              ? [
                  {
                    label: "Project settings…",
                    icon: "settings" as const,
                    onSelect: () => props.onSettings?.(w),
                  },
                ]
              : []),
            { label: "Choose a picture…", onSelect: () => chooseLogo(w) },
            ...(look()?.logo
              ? [{ label: "Use letters instead", onSelect: () => void setLogo(w, null) }]
              : []),
          ]),
      ...(here()
        ? [
            "separator" as const,
            ...(isBrowsing(w)
              ? []
              : [
                  w.trusted
                    ? {
                        label: "Stop trusting this project",
                        icon: "shield" as const,
                        onSelect: () => void setTrusted(w, false),
                      }
                    : {
                        label: "Trust this project…",
                        icon: "shield" as const,
                        onSelect: () => props.onTrust(),
                      },
                ]),
            {
              label: isBrowsing(w) ? "Go to the start screen" : "Close project",
              icon: "home" as const,
              onSelect: () =>
                void attempt("Couldn't close the project", () => props.actions.closeWorkspace()),
            },
          ]
        : []),
    ];
    openMenu(at, w.name, items);
  };
  const headKey = (e: KeyboardEvent) => {
    if (isBrowsing(project()) || e.altKey || e.ctrlKey) return;
    if (e.key !== (props.open ? "ArrowLeft" : "ArrowRight")) return;
    e.preventDefault();
    fold(project().id, props.open);
  };

  return (
    <section class="bw-group" data-here={here() ? "" : undefined}>
      <header>
        <button
          type="button"
          class="bw-project"
          data-nav={`project:${project().id}`}
          aria-expanded={props.open}
          aria-label={project().name}
          aria-current={here() ? "true" : undefined}
          title={project().path ?? undefined}
          tabIndex={props.reachable(`project:${project().id}`) ? 0 : -1}
          onClick={() => isBrowsing(project()) || fold(project().id, props.open)}
          onContextMenu={menu}
          onKeyDown={headKey}
          onFocus={() => props.onFocus(`project:${project().id}`)}
        >
          <Show when={!isBrowsing(project())} fallback={<Icon name={spaceIcon()} />}>
            <ProjectTile project={project()} small />
          </Show>
          <span class="bw-project-text">
            <span class="bw-project-name" dir="auto">
              {project().name}
            </span>
            <Show when={look()?.branch}>
              {(branch) => <span class="bw-branch">{branch()}</span>}
            </Show>
          </span>
          <Show when={!props.open && props.all.length > 0}>
            <Icon name="right" size={12} />
          </Show>
          <Show when={needs() > 0}>
            <span class="bw-running" title={`${needs()} waiting for you`}>
              <StateGlyph state="approval" />
              {needs()}
            </span>
          </Show>
          <Show when={working() > 0}>
            <span class="bw-running" title={`${working()} working`}>
              <StateGlyph state="working" />
              {working()}
            </span>
          </Show>
          <span class="ui-hidden">
            {needs() > 0 ? `${needs()} waiting for you` : ""}
            {working() > 0 ? `${working()} working` : ""}
          </span>
        </button>
        <span class="bw-row-actions">
          <IconButton
            icon="more"
            size={14}
            label={`Change ${project().name}`}
            aria-haspopup="menu"
            tabIndex={-1}
            onClick={(e) => menu(e.currentTarget)}
          />
        </span>
        <IconButton
          class="bw-add"
          icon="plus"
          size={14}
          label={`New conversation in ${project().name}`}
          onClick={() => props.onNew()}
        />
      </header>
      <Show when={props.open}>
        <Show when={isBrowsing(project())}>
          <div class="sb-browsing">
            <p>Building needs a project folder.</p>
            <Button icon="folder" onClick={() => props.onOpenProject()}>
              Add a project
            </Button>
          </div>
        </Show>
        <ul class="bw-threads rl-list" aria-label={`Conversations in ${project().name}`}>
          <For each={props.rows} fallback={<li class="sb-empty">{props.nothing}</li>}>
            {props.children}
          </For>
          <Show when={hidden() > 0 || props.onFewer}>
            <li>
              <button
                type="button"
                class="bw-more"
                data-nav={`more:${project().id}`}
                tabIndex={props.reachable(`more:${project().id}`) ? 0 : -1}
                onClick={() => (props.onFewer ? props.onFewer() : props.onMore())}
                onFocus={() => props.onFocus(`more:${project().id}`)}
              >
                {props.onFewer ? "Show fewer" : `Show ${hidden()} more`}
              </button>
            </li>
          </Show>
        </ul>
      </Show>
    </section>
  );
}
