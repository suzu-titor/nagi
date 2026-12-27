import { createSignal, createUniqueId, type JSX, Show } from "solid-js";
import type { AgentProvider, Origin, ThreadSummary, Workspace } from "../../lib/contracts";
import { Icon, IconButton, type IconName, openMenu } from "../../ui";
import { modelName, ProviderMark } from "../conversation";
import { conversation } from "../conversation/state";
import { layoutOf } from "./layouts";
import { ProjectTile } from "./ProjectTile";
import { RenameField } from "./RenameField";
import { buildSnoozeMenuItems } from "./SnoozeMenu";
import { resolveTopStatus, StateGlyph, StatusBadge } from "./StateGlyph";
import { hideHoverCard, showHoverCard } from "./ThreadHoverCard";
import {
  ago,
  canSnooze,
  formatSnoozeWake,
  isSnoozed,
  isWoke,
  providerWord,
  STATE_WORD,
  type ThreadState,
} from "./threads";

const helpersWord = (n: number) => `${n} ${n === 1 ? "helper" : "helpers"}`;

export interface RowAction {
  label: string;
  icon: IconName;
  run: () => void;
}

/** Where a conversation is from, as a small sign with its name. */
export const OriginMark = (props: { origin: Origin }) => (
  <span
    class="tk-mark"
    role="img"
    aria-label={`From ${layoutOf(props.origin).label}`}
    title={`From ${layoutOf(props.origin).label}`}
  >
    <Icon name={layoutOf(props.origin).icon} size={12} />
  </span>
);

/**
 * One conversation row:
 * - `variant="card"`: T3-style 3-line Build row (project + status/time/hover actions,
 *   title, branch/worktree + helpers + PR + provider mark).
 * - `variant="slim"`: 1-line 36px Settled/Archived row.
 * - `small`: compact 1-line row used by Browse/Research `RecentConversations`.
 */
export function ThreadRow(props: {
  thread: ThreadSummary;
  state: ThreadState;
  now: number;
  /** Ticks every second while working; falls back to `now`. */
  liveNow?: number;
  current: boolean;
  /** Part of a multi-selection. */
  selected?: boolean;
  /** Takes Tab. The arrow keys reach the other rows. */
  reachable: boolean;
  /** Visual density/anatomy. */
  variant?: "card" | "slim";
  /** Project metadata (shown on line 1 in card/slim views). */
  project?: Workspace;
  /** One line, in Browse/Research recent list. */
  small?: boolean;
  /** Set on one that belongs to another mode, or where the list is of all modes. */
  from?: Origin | null;
  renaming: boolean;
  onRenamed: (title: string | null) => void;
  onStartRename?: () => void;
  action: RowAction | null;
  onOpen: (e?: MouseEvent) => void;
  onMenu: (at: MouseEvent | HTMLElement) => void;
  onKey: (e: KeyboardEvent) => void;
  onFocus: () => void;
  /** Snooze callbacks for the hover clock button on card rows. */
  onSnooze?: (until: number) => void;
  onCustomSnooze?: () => void;
  onWake?: () => void;
  onUnpin?: () => void;
  /** Pointer down on Settle/Restore/Wake starts a drag-sweep across neighbouring rows. */
  onSweepStart?: (e: PointerEvent) => void;
  /** Active sweep/drag destination badge shown on this row. */
  badge?: string | null;
  /** Drag-to-reorder handle and drop indicators. */
  draggable?: boolean;
  dragging?: boolean;
  dropEdge?: "before" | "after" | null;
  onRowPointerDown?: (e: PointerEvent) => void;
  /** File drop onto a row opens it and attaches files. */
  onFileDrop?: (files: File[]) => void;
  /** Sidebar side for positioning the hover card. */
  hoverSide?: "left" | "right";
}): JSX.Element {
  const id = createUniqueId();
  let rowEl!: HTMLLIElement;
  const [fileOver, setFileOver] = createSignal(false);

  const t = () => props.thread;
  const clockNow = () => props.liveNow ?? props.now;
  const age = () => ago(t().activeAt, props.now);
  const word = () => STATE_WORD[props.state];
  const snoozed = () => isSnoozed(t(), props.now);
  const woke = () => isWoke(t(), props.now);
  const topStatus = () =>
    resolveTopStatus({ state: props.state, unread: t().unread, woke: woke() });
  const isCard = () => props.variant === "card";
  const isSlim = () => props.variant === "slim";
  const quietRead = () =>
    !props.current &&
    !props.selected &&
    !t().unread &&
    !woke() &&
    topStatus() === null &&
    !snoozed();

  const described = () =>
    [
      props.project?.name,
      props.from ? `From ${layoutOf(props.from).label}` : null,
      word(),
      t().unread ? "Not read yet" : null,
      woke() ? "Woke from snooze" : null,
      snoozed() && t().snoozedUntil != null
        ? `Snoozed, ${formatSnoozeWake(t().snoozedUntil as number, props.now)}`
        : null,
      t().pinned ? "Pinned" : null,
      props.selected ? "Selected" : null,
      t().provider ? providerWord(t().provider as string) : null,
      t().provider ? modelName(t().provider as AgentProvider["id"], t().model) : null,
      t().job ? "One of several on the same task" : null,
      t().branch ? `Branch ${t().branch}` : null,
      t().helpers ? helpersWord(t().helpers) : null,
      t().pullRequest ? `Pull request #${t().pullRequest?.number}` : null,
      age().long,
    ]
      .filter(Boolean)
      .join(", ");

  const enterHover = () => {
    if (props.small || props.renaming || props.dragging || !rowEl) return;
    showHoverCard({
      thread: t(),
      project: props.project ?? null,
      state: props.state,
      now: props.now,
      rect: rowEl.getBoundingClientRect(),
      side: props.hoverSide ?? "right",
    });
  };

  const openSnoozeMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    e.preventDefault();
    e.stopPropagation();
    hideHoverCard();
    if (!props.onSnooze || !props.onCustomSnooze) return;
    openMenu(
      e.currentTarget,
      "Snooze",
      buildSnoozeMenuItems(props.onSnooze, props.onCustomSnooze),
      "end",
    );
  };

  const handleDragOver = (e: DragEvent) => {
    if (!props.onFileDrop || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    setFileOver(true);
  };

  const handleDrop = (e: DragEvent) => {
    setFileOver(false);
    if (!props.onFileDrop || !e.dataTransfer?.files.length) return;
    e.preventDefault();
    props.onFileDrop([...e.dataTransfer.files]);
  };

  const handleDoubleClick = (e: MouseEvent) => {
    if (
      !props.onStartRename ||
      props.renaming ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    if ((e.target as HTMLElement).closest("button:not(.rl-row-main)")) return;
    e.preventDefault();
    hideHoverCard();
    props.onStartRename();
  };

  // Compact Browse/Research row (unchanged look for Browse and Research!)
  if (props.small || (!isCard() && !isSlim())) {
    return (
      <li
        ref={rowEl}
        class="sb-row bw-thread"
        data-current={props.current ? "" : undefined}
        data-line={props.project || props.small ? "" : undefined}
        data-small={props.small ? "" : undefined}
        data-unread={t().unread ? "" : undefined}
      >
        <Show
          when={!props.renaming}
          fallback={<RenameField title={t().title} onDone={props.onRenamed} />}
        >
          <button
            type="button"
            class="sb-row-main"
            data-nav={t().id}
            data-thread={t().id}
            aria-current={props.current ? "page" : undefined}
            aria-labelledby={`${id}-name`}
            aria-describedby={`${id}-about`}
            aria-keyshortcuts="F2 Delete"
            tabIndex={props.reachable ? 0 : -1}
            title={t().title}
            onClick={(e) => props.onOpen(e)}
            onContextMenu={(e) => props.onMenu(e)}
            onKeyDown={(e) => props.onKey(e)}
            onFocus={() => props.onFocus()}
          >
            <Show
              when={props.project}
              fallback={<StateGlyph state={props.state} unread={t().unread} />}
            >
              {(project) => <ProjectTile project={project()} small />}
            </Show>
            <span class="bw-thread-text">
              <span class="bw-thread-name">
                <span id={`${id}-name`} class="bw-row-title" dir="auto">
                  {t().title}
                </span>
                <Show when={t().pinned}>
                  <Icon name="pin" size={12} />
                </Show>
                <Show when={props.from}>{(origin) => <OriginMark origin={origin()} />}</Show>
                <span class="bw-age">{age().short}</span>
              </span>
            </span>
            <span id={`${id}-about`} class="ui-hidden">
              {described()}
            </span>
          </button>
          <span class="bw-row-actions">
            <Show when={props.action}>
              {(a) => (
                <IconButton
                  icon={a().icon}
                  size={14}
                  label={`${a().label} ${t().title}`}
                  tabIndex={-1}
                  onClick={() => a().run()}
                />
              )}
            </Show>
            <IconButton
              icon="more"
              size={14}
              label={`Change ${t().title}`}
              aria-haspopup="menu"
              tabIndex={-1}
              onClick={(e) => props.onMenu(e.currentTarget)}
            />
          </span>
        </Show>
      </li>
    );
  }

  // Slim 1-line row for Settled / Archived shelves (36px tall)
  if (isSlim()) {
    return (
      <li
        ref={rowEl}
        class="sb-row rl-row rl-slim"
        data-current={props.current ? "" : undefined}
        data-selected={props.selected ? "" : undefined}
        data-unread={t().unread ? "" : undefined}
        data-file-over={fileOver() ? "" : undefined}
        onPointerEnter={enterHover}
        onPointerLeave={hideHoverCard}
        onDragOver={handleDragOver}
        onDragLeave={() => setFileOver(false)}
        onDrop={handleDrop}
      >
        <Show
          when={!props.renaming}
          fallback={<RenameField title={t().title} onDone={props.onRenamed} />}
        >
          <button
            type="button"
            class="rl-row-main rl-slim-main"
            data-nav={t().id}
            data-thread={t().id}
            aria-current={props.current ? "page" : undefined}
            aria-labelledby={`${id}-name`}
            aria-describedby={`${id}-about`}
            aria-keyshortcuts="F2 Delete"
            tabIndex={props.reachable ? 0 : -1}
            onClick={(e) => {
              hideHoverCard();
              props.onOpen(e);
            }}
            onDblClick={handleDoubleClick}
            onContextMenu={(e) => {
              hideHoverCard();
              props.onMenu(e);
            }}
            onKeyDown={(e) => props.onKey(e)}
            onFocus={() => props.onFocus()}
          >
            <Show when={props.project}>
              {(project) => <ProjectTile project={project()} small />}
            </Show>
            <span id={`${id}-name`} class="rl-slim-title" dir="auto">
              {t().title}
            </span>
            <Show when={props.from}>{(origin) => <OriginMark origin={origin()} />}</Show>
            <Show when={props.badge} fallback={<span class="rl-time">{age().short}</span>}>
              {(label) => <span class="rl-sweep-badge">{label()}</span>}
            </Show>
            <span id={`${id}-about`} class="ui-hidden">
              {described()}
            </span>
          </button>
          <Show when={!props.badge && props.action}>
            {(a) => (
              <span class="rl-hover-actions">
                <button
                  type="button"
                  class="rl-action-pill"
                  aria-label={`${a().label} ${t().title}`}
                  tabIndex={-1}
                  onPointerDown={(e) => props.onSweepStart?.(e)}
                  onClick={(e) => {
                    e.stopPropagation();
                    hideHoverCard();
                    a().run();
                  }}
                >
                  <Icon name={a().icon} size={12} />
                  <span>{a().label}</span>
                </button>
              </span>
            )}
          </Show>
        </Show>
      </li>
    );
  }

  // Full T3-style 3-line Build card row
  const canHoverSnooze = () => !snoozed() && Boolean(props.onSnooze) && canSnooze(t(), props.state);

  return (
    <li
      ref={rowEl}
      class="sb-row rl-row rl-card"
      data-current={props.current ? "" : undefined}
      data-selected={props.selected ? "" : undefined}
      data-unread={t().unread ? "" : undefined}
      data-quiet={quietRead() ? "" : undefined}
      data-tied={t().job && t().job === conversation.open?.thread.job ? "" : undefined}
      data-dragging={props.dragging ? "" : undefined}
      data-drop={props.dropEdge ?? undefined}
      data-file-over={fileOver() ? "" : undefined}
      data-has-draft={t().draftText && t().state !== null ? "" : undefined}
      onPointerEnter={enterHover}
      onPointerLeave={hideHoverCard}
      onDragOver={handleDragOver}
      onDragLeave={() => setFileOver(false)}
      onDrop={handleDrop}
    >
      <Show
        when={!props.renaming}
        fallback={<RenameField title={t().title} onDone={props.onRenamed} />}
      >
        <button
          type="button"
          class="rl-row-main rl-card-main"
          data-nav={t().id}
          data-thread={t().id}
          aria-current={props.current ? "page" : undefined}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-about`}
          aria-keyshortcuts="F2 Delete"
          tabIndex={props.reachable ? 0 : -1}
          onPointerDown={(e) => {
            if (props.draggable) props.onRowPointerDown?.(e);
          }}
          onClick={(e) => {
            hideHoverCard();
            props.onOpen(e);
          }}
          onDblClick={handleDoubleClick}
          onContextMenu={(e) => {
            hideHoverCard();
            props.onMenu(e);
          }}
          onKeyDown={(e) => props.onKey(e)}
          onFocus={() => props.onFocus()}
        >
          {/* Line 1: project icon + project name + markers | status or relative time */}
          <span class="rl-line-top">
            <span class="rl-top-left">
              <Show when={props.project}>
                {(project) => <ProjectTile project={project()} small />}
              </Show>
              <Show when={props.project}>
                {(project) => (
                  <span class="rl-proj-name" dir="auto">
                    {project().name}
                  </span>
                )}
              </Show>
              <Show when={t().pinned}>
                <span class="rl-pin-mark" aria-hidden="true">
                  <Icon name="pin" size={11} />
                </span>
              </Show>
              <Show when={t().draftText && t().state !== null}>
                <span class="rl-draft-mark" title="Has unsent draft" aria-hidden="true">
                  <Icon name="compose" size={11} />
                </span>
              </Show>
              <Show when={props.from}>{(origin) => <OriginMark origin={origin()} />}</Show>
            </span>

            <span class="rl-top-right">
              <Show
                when={!props.badge}
                fallback={<span class="rl-sweep-badge">{props.badge}</span>}
              >
                <Show
                  when={snoozed() && t().snoozedUntil != null}
                  fallback={
                    <Show when={topStatus()} fallback={<span class="rl-time">{age().short}</span>}>
                      {(status) => (
                        <StatusBadge
                          status={status()}
                          startedAt={t().workingStartedAt}
                          now={clockNow()}
                        />
                      )}
                    </Show>
                  }
                >
                  <span class="rl-snooze-when">
                    <Icon name="clock" size={11} />
                    <span>{formatSnoozeWake(t().snoozedUntil as number, props.now)}</span>
                  </span>
                </Show>
              </Show>
            </span>
          </span>

          {/* Line 2: conversation title */}
          <span id={`${id}-name`} class="rl-title" dir="auto">
            {t().title}
          </span>

          {/* Line 3: branch / worktree on left; helpers, PR, provider mark on right */}
          <span class="rl-line-bottom">
            <span class="rl-bottom-left">
              {/* What tells apart those with the same task is who works at it. */}
              <Show when={t().job ? t().provider : null}>
                {(provider) => (
                  <span class="rl-branch" title="Several models work on this task">
                    <Icon name="layers" size={12} />
                    <span class="rl-branch-text">
                      {modelName(provider(), t().model) ?? providerWord(provider())}
                    </span>
                  </span>
                )}
              </Show>
              <Show when={!t().job && t().branch}>
                {(branch) => (
                  <span class="rl-branch">
                    <Icon name={t().worktreePath ? "worktree" : "branch"} size={12} />
                    <span class="rl-branch-text">{branch()}</span>
                  </span>
                )}
              </Show>
              <Show when={!t().job && !t().branch && t().provider}>
                {(provider) => (
                  <span class="rl-branch">
                    <span class="rl-branch-text">
                      {modelName(provider(), t().model) ?? providerWord(provider())}
                    </span>
                  </span>
                )}
              </Show>
            </span>
            <span class="rl-bottom-right">
              <Show when={t().helpers > 0 || t().helpersActive > 0}>
                <span
                  class="rl-meta-chip"
                  data-active={t().helpersActive > 0 ? "" : undefined}
                  title={helpersWord(t().helpersActive > 0 ? t().helpersActive : t().helpers)}
                >
                  <Icon name="bot" size={12} />
                  <span>{t().helpersActive > 0 ? t().helpersActive : t().helpers}</span>
                </span>
              </Show>
              <Show when={t().pullRequest}>
                {(pr) => (
                  <span
                    class="rl-meta-chip rl-pr-chip"
                    data-pr={pr().state}
                    title={`Pull request #${pr().number} (${pr().state})`}
                  >
                    <Icon name="pr" size={11} />
                    <span>#{pr().number}</span>
                  </span>
                )}
              </Show>
              <Show when={t().provider}>
                {(provider) => (
                  <span class="rl-provider" title={providerWord(provider())}>
                    <ProviderMark id={provider()} />
                  </span>
                )}
              </Show>
            </span>
          </span>

          <span id={`${id}-about`} class="ui-hidden">
            {described()}
          </span>
        </button>

        {/* Hover/focus actions sit cleanly over the top-right slot with zero layout shift */}
        <Show when={!props.badge && !props.dragging}>
          <span class="rl-hover-actions">
            <Show when={t().pinned && props.onUnpin}>
              <button
                type="button"
                class="rl-action-icon"
                aria-label={`Unpin ${t().title}`}
                title="Unpin"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  hideHoverCard();
                  props.onUnpin?.();
                }}
              >
                <Icon name="pinOff" size={12} />
              </button>
            </Show>
            <Show when={canHoverSnooze()}>
              <button
                type="button"
                class="rl-action-icon"
                aria-label={`Snooze ${t().title}`}
                aria-haspopup="menu"
                title="Snooze"
                tabIndex={-1}
                onClick={openSnoozeMenu}
              >
                <Icon name="clock" size={12} />
              </button>
            </Show>
            <Show when={snoozed() && props.onWake}>
              <button
                type="button"
                class="rl-action-pill"
                aria-label={`Wake ${t().title}`}
                tabIndex={-1}
                onPointerDown={(e) => props.onSweepStart?.(e)}
                onClick={(e) => {
                  e.stopPropagation();
                  hideHoverCard();
                  props.onWake?.();
                }}
              >
                <Icon name="alarmOff" size={12} />
                <span>Wake</span>
              </button>
            </Show>
            <Show when={!snoozed() && props.action}>
              {(a) => (
                <button
                  type="button"
                  class="rl-action-pill"
                  aria-label={`${a().label} ${t().title}`}
                  tabIndex={-1}
                  onPointerDown={(e) => props.onSweepStart?.(e)}
                  onClick={(e) => {
                    e.stopPropagation();
                    hideHoverCard();
                    a().run();
                  }}
                >
                  <Icon name={a().icon} size={12} />
                  <span>{a().label}</span>
                </button>
              )}
            </Show>
          </span>
        </Show>
      </Show>
    </li>
  );
}
