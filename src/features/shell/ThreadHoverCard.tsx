import { createSignal, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { AgentProvider, ThreadSummary, Workspace } from "../../lib/contracts";
import { Icon } from "../../ui";
import { modelName, ProviderMark } from "../conversation";
import { ProjectTile } from "./ProjectTile";
import { formatSnoozeWake, isSnoozed, providerWord, STATE_WORD, type ThreadState } from "./threads";

export interface HoverCardData {
  thread: ThreadSummary;
  project: Workspace | null;
  state: ThreadState;
  now: number;
  rect: DOMRect;
  side: "left" | "right";
}

const DELAY_MS = 420;
const [card, setCard] = createSignal<HoverCardData | null>(null);
let openTimer: ReturnType<typeof setTimeout> | undefined;

export function showHoverCard(data: HoverCardData): void {
  clearTimeout(openTimer);
  // If a card is already visible, switch immediately as the pointer glides down rows.
  if (card() !== null) {
    setCard(data);
    return;
  }
  openTimer = setTimeout(() => {
    openTimer = undefined;
    setCard(data);
  }, DELAY_MS);
}

export function hideHoverCard(): void {
  clearTimeout(openTimer);
  openTimer = undefined;
  setCard(null);
}

/** Single floating hover card shared by every row in BuildRail so rows mount zero portals. */
export function ThreadHoverCardHost() {
  onCleanup(hideHoverCard);

  const position = () => {
    const current = card();
    if (!current) return { left: "0px", top: "0px" };
    const cardWidth = 288;
    const gap = 8;
    const x =
      current.side === "right"
        ? Math.min(current.rect.right + gap, window.innerWidth - cardWidth - 12)
        : Math.max(12, current.rect.left - cardWidth - gap);
    const y = Math.max(12, Math.min(current.rect.top, window.innerHeight - 220));
    return { left: `${x}px`, top: `${y}px` };
  };

  return (
    <Show when={card()}>
      {(info) => {
        const t = () => info().thread;
        const p = () => info().project;
        const model = () =>
          t().provider ? modelName(t().provider as AgentProvider["id"], t().model) : null;
        const snoozed = () => isSnoozed(t(), info().now);
        const helpersText = () => {
          const total = t().helpers;
          const active = t().helpersActive;
          if (active > 0)
            return `${active} active of ${total} ${total === 1 ? "helper" : "helpers"}`;
          return `${total} ${total === 1 ? "helper" : "helpers"}`;
        };
        return (
          <Portal>
            <div class="rl-hover-card" role="tooltip" style={position()}>
              <div class="rl-hover-title" dir="auto">
                {t().title}
              </div>
              <div class="rl-hover-rows">
                <Show when={p()}>
                  {(project) => (
                    <div class="rl-hover-row">
                      <ProjectTile project={project()} small />
                      <span class="rl-hover-val" dir="auto">
                        {project().name}
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={t().branch}>
                  {(branch) => (
                    <div class="rl-hover-row">
                      <Icon name={t().worktreePath ? "worktree" : "branch"} size={13} />
                      <span class="rl-hover-mono">{branch()}</span>
                    </div>
                  )}
                </Show>
                <Show when={t().worktreePath}>
                  {(wt) => (
                    <div class="rl-hover-row">
                      <Icon name="folder" size={13} />
                      <span class="rl-hover-mono rl-hover-path">{wt()}</span>
                    </div>
                  )}
                </Show>
                <Show when={t().provider}>
                  {(provider) => (
                    <div class="rl-hover-row">
                      <ProviderMark id={provider()} />
                      <span class="rl-hover-val">
                        {providerWord(provider())}
                        {model() ? ` · ${model()}` : ""}
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={t().helpers > 0}>
                  <div class="rl-hover-row">
                    <Icon name="bot" size={13} />
                    <span class="rl-hover-val">{helpersText()}</span>
                  </div>
                </Show>
                <Show when={t().pullRequest}>
                  {(pr) => (
                    <div class="rl-hover-row">
                      <Icon name="pr" size={13} />
                      <span class="rl-hover-val">
                        Pull request #{pr().number} · {pr().state}
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={snoozed() && t().snoozedUntil != null}>
                  <div class="rl-hover-row">
                    <Icon name="clock" size={13} />
                    <span class="rl-hover-val">
                      Snoozed · {formatSnoozeWake(t().snoozedUntil as number, info().now)}
                    </span>
                  </div>
                </Show>
                <Show when={info().state === "failed" || info().state === "cut"}>
                  <div class="rl-hover-row rl-hover-danger">
                    <Icon name="alert" size={13} />
                    <span class="rl-hover-val">{STATE_WORD[info().state]}</span>
                  </div>
                </Show>
                <Show when={t().autoSettle === false}>
                  <div class="rl-hover-row">
                    <Icon name="check" size={13} />
                    <span class="rl-hover-val">Automatic settling off</span>
                  </div>
                </Show>
              </div>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
