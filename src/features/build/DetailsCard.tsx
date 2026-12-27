import { createEffect, createResource, For, on, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ProjectScript, WorkState } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Icon, IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { conversation, threadId } from "../conversation";
import {
  branchTick,
  devServers,
  openToolTab,
  runProjectScript,
  scriptsOpen,
  setScriptsOpen,
} from "../shell/tools";
import { BranchMenu } from "./BranchMenu";
import { projectChanged, reviewTick } from "./review-state";

function placeLabel(state: WorkState | null | undefined): string {
  const place = conversation.open?.thread.place;
  if (place?.kind === "worktree") return "Worktree";
  if (place?.kind === "copy") return "Nagi's copy";
  if (state?.path) return "Project folder";
  return "Local folder";
}

function shortHost(raw: string): string {
  try {
    const u = new URL(raw);
    return u.host + (u.pathname !== "/" ? u.pathname : "");
  } catch {
    return raw;
  }
}

/** Floating card in the top-right margin of Build's conversation (280px, radius 16, moves no text). */
export function DetailsCard(props: { onOpenUrl: (url: string) => void; onTrust: () => void }) {
  let card!: HTMLElement;
  const trusted = () => {
    const w = workspace();
    return w?.trusted && w.path ? w : null;
  };

  const [workState, { refetch: refetchWork }] = createResource(
    () => {
      const w = trusted();
      const tid = threadId();
      return w && tid ? { workspaceId: w.id, threadId: tid } : null;
    },
    async ({ threadId: tid }) => call("work_state", { threadId: tid }).catch(() => null),
  );

  const [apps] = createResource(async () => call("work_apps").catch(() => []));

  const [scripts, { refetch: refetchScripts }] = createResource(
    () => workspace()?.id ?? null,
    async (workspaceId) => call("script_list", { workspaceId }).catch(() => [] as ProjectScript[]),
  );

  createEffect(
    on(
      reviewTick,
      () => {
        void refetchWork();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      scriptsOpen,
      (open) => {
        if (!open) void refetchScripts();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      branchTick,
      () => {
        const btn = card?.querySelector<HTMLButtonElement>(".bf-details-branch button");
        btn?.click();
      },
      { defer: true },
    ),
  );

  const primaryApp = () => {
    const list = apps() ?? [];
    return list.find((a) => a.id === "vscode") ?? list[0] ?? null;
  };

  const openIn = async (appId: string) => {
    const w = workspace();
    if (!w) return;
    if (!w.trusted) {
      props.onTrust();
      return;
    }
    try {
      await call("work_open_in", {
        threadId: threadId() ?? "",
        workspaceId: w.id,
        app: appId,
        path: null,
      });
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not open that folder.", { error: true });
    }
  };

  const showAppsMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const list = apps() ?? [];
    if (!list.length) return;
    const items: MenuItem[] = list.map((a) => ({
      label: `Open in ${a.name}`,
      icon:
        a.id === "explorer"
          ? "folder"
          : a.id === "wt" || a.id === "powershell"
            ? "terminal"
            : "popout",
      onSelect: () => void openIn(a.id),
    }));
    openMenu(e.currentTarget, "Open in", items, "end");
  };

  const helpers = () => conversation.open?.helpers ?? [];
  const servers = () => devServers();
  const state = () => workState.latest;

  return (
    <aside ref={card} class="bf-details" aria-label="Conversation details">
      <div class="bf-details-group">
        <div
          class="bf-details-row bf-details-static"
          title={state()?.path ?? workspace()?.path ?? ""}
        >
          <Icon
            name={conversation.open?.thread.place?.kind === "worktree" ? "worktree" : "folder"}
            size={14}
          />
          <span class="bf-details-text">{placeLabel(state())}</span>
        </div>

        <Show when={primaryApp()}>
          {(app) => (
            <div class="bf-details-split-row">
              <button
                type="button"
                class="bf-details-row bf-details-action"
                onClick={() => void openIn(app().id)}
              >
                <Icon name="popout" size={14} />
                <span class="bf-details-text">Open in {app().name}</span>
              </button>
              <Show when={(apps()?.length ?? 0) > 1}>
                <IconButton
                  icon="down"
                  label="Open in another application"
                  aria-haspopup="menu"
                  onClick={showAppsMenu}
                />
              </Show>
            </div>
          )}
        </Show>

        <For each={scripts() ?? []}>
          {(script) => (
            <button
              type="button"
              class="bf-details-row bf-details-action"
              title={script.command}
              onClick={() => {
                if (!workspace()?.trusted) {
                  props.onTrust();
                  return;
                }
                runProjectScript({ name: script.name, command: script.command, url: script.url });
              }}
            >
              <Icon name="play" size={13} />
              <span class="bf-details-text">{script.name}</span>
              <Show when={script.url}>
                <span class="bf-details-meta">{shortHost(script.url ?? "")}</span>
              </Show>
            </button>
          )}
        </For>

        <button
          type="button"
          class="bf-details-row bf-details-action bf-details-muted"
          onClick={() => setScriptsOpen(true)}
        >
          <Icon name="plus" size={14} />
          <span class="bf-details-text">
            {(scripts()?.length ?? 0) > 0 ? "Edit project scripts" : "Add project script"}
          </span>
        </button>
      </div>

      <Show when={trusted()}>
        <div class="bf-details-group">
          <div class="bf-details-row bf-details-branch">
            <Icon name="branch" size={14} />
            <BranchMenu
              workspaceId={trusted()?.id ?? ""}
              threadId={threadId()}
              branch={state()?.branch ?? null}
              onChanged={() => {
                projectChanged();
                void refetchWork();
              }}
            />
            <Show when={(state()?.ahead ?? 0) > 0 || (state()?.behind ?? 0) > 0}>
              <span class="bf-details-meta">
                {state()?.ahead ? `↑${state()?.ahead}` : ""}
                {state()?.behind ? ` ↓${state()?.behind}` : ""}
              </span>
            </Show>
          </div>

          <button
            type="button"
            class="bf-details-row bf-details-action"
            onClick={() => openToolTab("changes")}
          >
            <Icon name="changes" size={14} />
            <span class="bf-details-text">
              Changes
              <Show when={state()?.base}>
                {(base) => <span class="bf-details-vs"> vs {base()}</span>}
              </Show>
            </span>
            <Show when={state()}>
              {(s) => (
                <span class="bf-details-diff">
                  <span class="bf-diff-add">+{s().added}</span>
                  <span class="bf-diff-del">-{s().removed}</span>
                </span>
              )}
            </Show>
          </button>

          <Show when={state()?.pullRequest}>
            {(pr) => (
              <button
                type="button"
                class="bf-details-row bf-details-action"
                onClick={() => props.onOpenUrl(pr().url)}
              >
                <Icon name="pr" size={14} />
                <span class="bf-details-text">
                  #{pr().number} {pr().title}
                </span>
                <Show
                  when={pr().checks.failed > 0 || pr().checks.running > 0 || pr().checks.passed > 0}
                >
                  <span
                    class="bf-details-meta"
                    data-state={
                      pr().checks.failed > 0
                        ? "failed"
                        : pr().checks.running > 0
                          ? "running"
                          : "passed"
                    }
                  >
                    {pr().checks.failed > 0
                      ? `${pr().checks.failed} failed`
                      : pr().checks.running > 0
                        ? `${pr().checks.running} running`
                        : `${pr().checks.passed} passed`}
                  </span>
                </Show>
              </button>
            )}
          </Show>
        </div>
      </Show>

      <Show when={servers().length > 0}>
        <div class="bf-details-group">
          <div class="bf-details-label">Dev servers</div>
          <For each={servers()}>
            {(srv) => (
              <button
                type="button"
                class="bf-details-row bf-details-action"
                onClick={() => props.onOpenUrl(srv.url)}
              >
                <Icon name="globe" size={14} />
                <span class="bf-details-text">{shortHost(srv.url)}</span>
                <span class="bf-details-meta">Open</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={helpers().length > 0}>
        <div class="bf-details-group">
          <div class="bf-details-row bf-details-static">
            <Icon name="bot" size={14} />
            <span class="bf-details-text">Helpers</span>
            <span class="bf-details-meta">{helpers().length}</span>
          </div>
        </div>
      </Show>
    </aside>
  );
}
