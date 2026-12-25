import { createUniqueId, type JSX, Show } from "solid-js";
import type { AgentProvider, Origin, ThreadSummary, Workspace } from "../../lib/contracts";
import { Icon, IconButton, type IconName } from "../../ui";
import { modelName, ProviderMark } from "../conversation";
import { layoutOf } from "./layouts";
import { ProjectTile } from "./ProjectTile";
import { RenameField } from "./RenameField";
import { StateGlyph } from "./StateGlyph";
import { ago, PROVIDER, STATE_WORD, type ThreadState } from "./threads";

/** What has to be read, not only seen as a sign at the edge. */
const SAID: ThreadState[] = [
  "approval",
  "question",
  "working",
  "queued",
  "review",
  "failed",
  "cut",
];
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

/** One conversation in the Build rail: its name and age, then who works on it and where. */
export function ThreadRow(props: {
  thread: ThreadSummary;
  state: ThreadState;
  now: number;
  current: boolean;
  /** Takes Tab. The arrow keys reach the other rows. */
  reachable: boolean;
  /** Set where conversations of several projects share a list. Then a row is one line. */
  project?: Workspace;
  /** One line, in a list that is small. */
  small?: boolean;
  /** Set on one that belongs to another mode, or where the list is of all modes. */
  from?: Origin | null;
  renaming: boolean;
  onRenamed: (title: string | null) => void;
  action: RowAction | null;
  onOpen: () => void;
  onMenu: (at: MouseEvent | HTMLElement) => void;
  onKey: (e: KeyboardEvent) => void;
  onFocus: () => void;
}): JSX.Element {
  const id = createUniqueId();
  const t = () => props.thread;
  const age = () => ago(t().activeAt, props.now);
  const word = () => STATE_WORD[props.state];
  const described = () =>
    [
      props.project?.name,
      props.from ? `From ${layoutOf(props.from).label}` : null,
      word(),
      t().unread ? "Not read yet" : null,
      t().pinned ? "Favorite" : null,
      t().provider ? PROVIDER[t().provider as AgentProvider["id"]] : null,
      t().provider ? modelName(t().provider as AgentProvider["id"], t().model) : null,
      t().branch ? `Branch ${t().branch}` : null,
      t().helpers ? helpersWord(t().helpers) : null,
      age().long,
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <li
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
          onClick={() => props.onOpen()}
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
                <Icon name="star" size={12} />
              </Show>
              <Show when={props.from}>{(origin) => <OriginMark origin={origin()} />}</Show>
              <span class="bw-age">{age().short}</span>
            </span>
            <Show when={!props.project && !props.small}>
              <span class="bw-facts">
                <Show when={SAID.includes(props.state)}>
                  <span class="bw-word" data-state={props.state}>
                    {word()}
                  </span>
                </Show>
                <Show when={t().provider}>
                  {(provider) => (
                    <span class="bw-who">
                      <ProviderMark id={provider()} />
                      <span>{modelName(provider(), t().model) ?? PROVIDER[provider()]}</span>
                    </span>
                  )}
                </Show>
                <Show when={!t().provider}>
                  <span>{word()}</span>
                </Show>
                <Show when={t().branch}>
                  {(branch) => <span class="bw-branch">{branch()}</span>}
                </Show>
                <Show when={t().helpers > 0}>
                  <span>{helpersWord(t().helpers)}</span>
                </Show>
              </span>
            </Show>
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
